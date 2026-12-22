//! 利用者シナリオ: SNS 投稿用の書き出しの仕上げ（docs/system/scenarios/sns-export-finish.md / Issue #57）。
//!
//! 縦動画を SNS へ投稿する制作者が、書き出しの指定だけで画質・色・動き・音の大きさをそろえる。
//! 判定の根拠は常に書き出したファイルの実測（ffprobe・ebur128・signalstats・ssim）とし、
//! 書き出し結果の JSON は実測と突き合わせる補助として扱う。素材はすべて ffmpeg で作る中立な試験素材。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EncoderSpeed,
    ExportQuality, FrameRateMode, LoudnessPreset, LoudnessStatus, SubtitleCue, SubtitleStyle,
    TimelineClip, VideoEncodingSettings, VideoExportOutcome, VideoExportSpec,
};
use shitateya_core::media_binaries::{
    is_media_binary_available, resolve_media_binary, MediaBinary,
};

static SEQ: AtomicU32 = AtomicU32::new(1);

/// 6 色の帯（上から赤・緑・青・灰・ほぼ白・ほぼ黒）。
const BANDS: [(u8, u8, u8); 6] = [
    (200, 50, 50),
    (40, 180, 60),
    (40, 60, 200),
    (128, 128, 128),
    (235, 235, 235),
    (16, 16, 16),
];

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "shitateya_sns_export_{label}_{}_{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).expect("workspace dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    fn file_names(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.root)
            .expect("read workspace")
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        names
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn media_tools_available() -> bool {
    let ok = is_media_binary_available(MediaBinary::Ffmpeg)
        && is_media_binary_available(MediaBinary::Ffprobe);
    if !ok {
        eprintln!("ffmpeg / ffprobe が無いため、実書き出しのシナリオを飛ばします");
    }
    ok
}

fn tool(binary: MediaBinary) -> Command {
    Command::new(resolve_media_binary(binary).expect("media binary").path)
}

fn run_ffmpeg(args: &[&str]) -> String {
    let out = tool(MediaBinary::Ffmpeg)
        .args(["-hide_banner", "-nostats", "-y"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert!(out.status.success(), "ffmpeg failed: {args:?}\n{stderr}");
    stderr
}

fn s(path: &Path) -> &str {
    path.to_str().expect("utf8 path")
}

// ---- 試験素材 ----

fn make_motion_video(path: &Path, width: u32, height: u32, fps: u32, seconds: f64) {
    make_motion_video_at(path, width, height, &fps.to_string(), seconds);
}

/// `rate` は `30000/1001` のような比でもよい。
fn make_motion_video_at(path: &Path, width: u32, height: u32, rate: &str, seconds: f64) {
    run_ffmpeg(&[
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        &format!("testsrc2=size={width}x{height}:rate={rate}:duration={seconds}"),
        "-c:v",
        "libx264",
        "-crf",
        "12",
        "-pix_fmt",
        "yuv420p",
        s(path),
    ]);
}

fn bands_filter(width: u32, height: u32) -> String {
    let band_h = height / 6;
    let mut filter = format!("color=c=black:s={width}x{height}:d=1");
    for (i, (r, g, b)) in BANDS.iter().enumerate() {
        filter.push_str(&format!(
            ",drawbox=y={}:w={width}:h={band_h}:color=0x{r:02X}{g:02X}{b:02X}:t=fill",
            i as u32 * band_h
        ));
    }
    filter
}

fn make_band_png(path: &Path, width: u32, height: u32) {
    run_ffmpeg(&[
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        &bands_filter(width, height),
        "-frames:v",
        "1",
        s(path),
    ]);
}

/// JPEG（フルレンジ yuvj420p・BT.601 の記録）にした色の帯。スマホ写真と同じ記録になる。
fn make_band_jpeg(png: &Path, path: &Path) {
    run_ffmpeg(&[
        "-loglevel",
        "error",
        "-i",
        s(png),
        "-q:v",
        "1",
        "-pix_fmt",
        "yuvj420p",
        s(path),
    ]);
}

/// 色の帯の動画。`matrix` は bt709 か bt601 で、変換も記録もその規格にそろえる。
fn make_band_video(png: &Path, path: &Path, matrix: &str) {
    let (space, primaries, trc) = if matrix == "bt709" {
        ("bt709", "bt709", "bt709")
    } else {
        ("smpte170m", "smpte170m", "smpte170m")
    };
    run_ffmpeg(&[
        "-loglevel",
        "error",
        "-loop",
        "1",
        "-t",
        "1.5",
        "-r",
        "30",
        "-i",
        s(png),
        "-vf",
        &format!("scale=out_color_matrix={matrix}:out_range=tv,format=yuv420p"),
        "-colorspace",
        space,
        "-color_primaries",
        primaries,
        "-color_trc",
        trc,
        "-color_range",
        "tv",
        "-c:v",
        "libx264",
        "-crf",
        "4",
        s(path),
    ]);
}

fn make_sine(path: &Path, amplitude: f64, seconds: f64) {
    run_ffmpeg(&[
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        &format!("sine=frequency=440:sample_rate=48000:duration={seconds}"),
        "-af",
        &format!("volume={amplitude},aformat=channel_layouts=stereo"),
        "-c:a",
        "pcm_s16le",
        s(path),
    ]);
}

/// 普段は静かな正弦波で、1 秒ごとに短く強いクリックが混じる音（ピークが高く平均が低い）。
fn make_peaky(path: &Path, seconds: f64) {
    make_aeval(
        path,
        "0.06*sin(2*PI*330*t)+0.95*lt(mod(t\\,1)\\,0.0005)",
        seconds,
    );
}

/// 音の大きさの大半が強いクリックそのものの音。真のピークを守ると目標の大きさに届かない。
fn make_click_dominated(path: &Path, seconds: f64) {
    make_aeval(
        path,
        "0.02*sin(2*PI*330*t)+0.9*lt(mod(t\\,0.5)\\,0.004)*sin(2*PI*2000*t)",
        seconds,
    );
}

fn make_aeval(path: &Path, expr: &str, seconds: f64) {
    run_ffmpeg(&[
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        &format!("aevalsrc='{expr}':s=48000:d={seconds}"),
        "-af",
        "aformat=channel_layouts=stereo",
        "-c:a",
        "pcm_s16le",
        s(path),
    ]);
}

// ---- 作品づくり ----

fn clip(id: &str, source: &Path, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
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

fn new_project(app: &ShitateyaApp, width: u32, height: u32, fps: u32) -> String {
    app.create_project(
        "SNS export".to_string(),
        CanvasSpec {
            width,
            height,
            fps,
            background_hex: "#000000".to_string(),
        },
        "scenario",
    )
    .expect("project created")
    .document
    .id
}

fn place(app: &ShitateyaApp, project_id: &str, track: &str, clip: TimelineClip) {
    app.add_timeline_clip(
        project_id,
        track,
        clip,
        ClipPlacementMode::Exact,
        "scenario",
    )
    .expect("clip placed");
}

fn spec(out: &Path, width: u32, height: u32, fps: u32) -> VideoExportSpec {
    VideoExportSpec {
        output_path: out.to_string_lossy().to_string(),
        width,
        height,
        fps,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn export(
    app: &ShitateyaApp,
    project_id: &str,
    spec: &VideoExportSpec,
    settings: &VideoEncodingSettings,
) -> VideoExportOutcome {
    let outcome = app
        .export_video_with_encoding(project_id, spec, settings)
        .expect("export succeeds");
    assert!(outcome.executed_ffmpeg, "ffmpeg must actually run");
    let size = fs::metadata(&spec.output_path)
        .expect("output exists")
        .len();
    assert!(size > 0, "output must not be empty");
    outcome
}

// ---- 実測 ----

fn probe_stream(path: &Path, selector: &str, entries: &str) -> Vec<(String, String)> {
    let out = tool(MediaBinary::Ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            selector,
            "-show_entries",
            &format!("stream={entries}"),
            "-of",
            "default=nw=1",
            s(path),
        ])
        .output()
        .expect("ffprobe runs");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn probe_value(path: &Path, selector: &str, key: &str) -> String {
    probe_stream(path, selector, key)
        .into_iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v)
        .unwrap_or_default()
}

fn video_bitrate_kbps(path: &Path) -> f64 {
    probe_value(path, "v:0", "bit_rate")
        .parse::<f64>()
        .expect("video bit_rate")
        / 1000.0
}

fn rational(text: &str) -> f64 {
    let (n, d) = text.split_once('/').expect("rational");
    n.parse::<f64>().unwrap() / d.parse::<f64>().unwrap()
}

/// x264 が書き出したファイルに残す設定（`x264 - core ... options: ...`）から項目を読む。
fn x264_option(path: &Path, key: &str) -> Option<String> {
    let bytes = fs::read(path).expect("read mp4");
    let text = String::from_utf8_lossy(&bytes);
    let start = text.find("options: ")?;
    let opts: String = text[start..].chars().take(2000).collect();
    opts.split_whitespace()
        .find_map(|tok| tok.strip_prefix(&format!("{key}=")).map(str::to_string))
}

fn ssim_against(path: &Path, reference: &Path) -> f64 {
    let stderr = run_ffmpeg(&[
        "-i",
        s(path),
        "-i",
        s(reference),
        "-lavfi",
        "[0:v][1:v]ssim",
        "-f",
        "null",
        "-",
    ]);
    let tail = &stderr[stderr.rfind("All:").expect("ssim All:") + 4..];
    tail.split_whitespace().next().unwrap().parse().unwrap()
}

/// 連続するコマの輝度の差（YDIF）を、最初のコマを除いて返す。
fn frame_differences(path: &Path) -> Vec<f64> {
    let stderr = run_ffmpeg(&[
        "-i",
        s(path),
        "-vf",
        "signalstats,metadata=print:key=lavfi.signalstats.YDIF",
        "-f",
        "null",
        "-",
    ]);
    let values: Vec<f64> = stderr
        .lines()
        .filter_map(|l| l.split("lavfi.signalstats.YDIF=").nth(1))
        .map(|v| v.trim().parse().unwrap())
        .collect();
    values.into_iter().skip(1).collect()
}

fn duplicated_frames(path: &Path) -> usize {
    frame_differences(path)
        .into_iter()
        .filter(|d| *d < 0.15)
        .count()
}

fn counted_frames(path: &Path) -> u32 {
    let out = tool(MediaBinary::Ffprobe)
        .args([
            "-v",
            "error",
            "-count_frames",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=nb_read_frames",
            "-of",
            "default=nw=1:nk=1",
            s(path),
        ])
        .output()
        .expect("ffprobe count");
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}

/// 書き出した MP4 の AAC をそのまま ebur128（真のピーク付き）で測る。
fn ebur128(path: &Path) -> (f64, f64) {
    let stderr = run_ffmpeg(&[
        "-i",
        s(path),
        "-map",
        "0:a",
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
    ]);
    let summary = &stderr[stderr.rfind("Summary:").expect("ebur128 summary")..];
    let read = |label: &str| -> f64 {
        let rest = &summary[summary.find(label).expect(label) + label.len()..];
        let token = rest.split_whitespace().next().unwrap();
        if token.starts_with("-inf") {
            f64::NEG_INFINITY
        } else {
            token.parse().unwrap()
        }
    };
    (read("I:"), read("Peak:"))
}

const READ_BACK_BT709: &str =
    "scale=in_color_matrix=bt709:in_range=tv:out_range=pc:flags=accurate_rnd+full_chroma_int,format=rgb24";
/// 素材自身の記録（変換式・レンジ）どおりに読む。これを「元の色」とする。
const READ_AS_RECORDED: &str = "scale=out_range=pc:flags=accurate_rnd+full_chroma_int,format=rgb24";

/// 指定時刻の 1 コマを RGB で読む。
struct RgbFrame {
    bytes: Vec<u8>,
    width: u32,
}

impl RgbFrame {
    fn read(path: &Path, time_sec: f64, filter: &str, width: u32) -> Self {
        let raw = path.with_extension(format!("{}.rgb", (time_sec * 1000.0) as u32));
        // 静止画（JPEG）に -ss 0 を付けると ffmpeg がコマを読まないため、0 秒のときは付けない。
        let seek = format!("{time_sec:.3}");
        let mut args = vec!["-loglevel", "error"];
        if time_sec > 0.0 {
            args.extend(["-ss", seek.as_str()]);
        }
        args.extend([
            "-i",
            s(path),
            "-frames:v",
            "1",
            "-vf",
            filter,
            "-f",
            "rawvideo",
            s(&raw),
        ]);
        run_ffmpeg(&args);
        let bytes = fs::read(&raw).expect("raw frame");
        let _ = fs::remove_file(&raw);
        Self { bytes, width }
    }

    fn at(&self, x: u32, y: u32) -> (i32, i32, i32) {
        let i = ((y * self.width + x) * 3) as usize;
        (
            self.bytes[i] as i32,
            self.bytes[i + 1] as i32,
            self.bytes[i + 2] as i32,
        )
    }
}

fn assert_bt709_limited(path: &Path) {
    let fields = probe_stream(
        path,
        "v:0",
        "pix_fmt,color_range,color_space,color_primaries,color_transfer",
    );
    let get = |k: &str| {
        fields
            .iter()
            .find(|(key, _)| key == k)
            .map(|(_, v)| v.as_str())
    };
    assert_eq!(get("pix_fmt"), Some("yuv420p"), "{path:?} {fields:?}");
    assert_eq!(get("color_range"), Some("tv"), "{path:?} {fields:?}");
    assert_eq!(get("color_space"), Some("bt709"), "{path:?} {fields:?}");
    assert_eq!(get("color_primaries"), Some("bt709"), "{path:?} {fields:?}");
    assert_eq!(get("color_transfer"), Some("bt709"), "{path:?} {fields:?}");
}

// ---- シナリオ ----

/// 通常の経過 1〜3: 既定は SNS 向けの高画質で BT.709 通常レンジ。下書き・中間・目標ビットレートも選べる。
#[test]
fn scenario_default_export_is_sns_quality_and_quality_choices_show_in_the_file() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("quality");
    let app = ShitateyaApp::new();
    let source = ws.path("motion20.mp4");
    make_motion_video(&source, 1080, 1920, 20, 3.0);
    let project_id = new_project(&app, 1080, 1920, 20);
    place(&app, &project_id, "v1", clip("motion", &source, 0, 3_000));

    let default_out = ws.path("default.mp4");
    let default_outcome = export(
        &app,
        &project_id,
        &spec(&default_out, 1080, 1920, 20),
        &VideoEncodingSettings::default(),
    );
    let legacy_out = ws.path("legacy_veryfast_crf20.mp4");
    export(
        &app,
        &project_id,
        &spec(&legacy_out, 1080, 1920, 20),
        &VideoEncodingSettings {
            encoder_preset: Some(EncoderSpeed::Veryfast),
            crf: Some(20),
            ..VideoEncodingSettings::default()
        },
    );

    // 既定は従来の固定設定より明確に厚く、元映像に近い。
    let default_kbps = video_bitrate_kbps(&default_out);
    let legacy_kbps = video_bitrate_kbps(&legacy_out);
    assert!(
        default_kbps >= legacy_kbps * 1.3,
        "default {default_kbps:.0}kbps must be >= 1.3x legacy {legacy_kbps:.0}kbps"
    );
    let default_ssim = ssim_against(&default_out, &source);
    let legacy_ssim = ssim_against(&legacy_out, &source);
    assert!(
        default_ssim >= legacy_ssim,
        "default SSIM {default_ssim} must be >= legacy SSIM {legacy_ssim}"
    );
    assert_bt709_limited(&default_out);

    // JSON の画質の設定は、ファイルに x264 が記録した設定と一致する。
    let applied = default_outcome.encoding.expect("applied encoding reported");
    assert_eq!(applied.quality, ExportQuality::SocialHigh);
    assert_eq!(applied.encoder_preset, EncoderSpeed::Slow);
    assert_eq!(applied.crf, Some(17));
    assert_eq!(applied.color.range, "tv");
    assert_eq!(applied.color.matrix, "bt709");
    assert_eq!(x264_option(&default_out, "crf").as_deref(), Some("17.0"));
    let default_subme: u32 = x264_option(&default_out, "subme").unwrap().parse().unwrap();

    // GUI（Tauri IPC）が呼ぶ指定なしの書き出しも、同じ既定（slow・CRF 17・BT.709 通常レンジ）になる。
    let gui_out = ws.path("gui_default.mp4");
    app.export_video(&project_id, &spec(&gui_out, 1080, 1920, 20))
        .expect("export without settings");
    assert_bt709_limited(&gui_out);
    assert_eq!(x264_option(&gui_out, "crf").as_deref(), Some("17.0"));
    assert_eq!(
        x264_option(&gui_out, "subme"),
        x264_option(&default_out, "subme")
    );

    // 下書き・中間: 速い設定で、ビットレートは draft < balanced < social_high。色は同じ。
    let draft_out = ws.path("draft.mp4");
    export(
        &app,
        &project_id,
        &spec(&draft_out, 1080, 1920, 20),
        &VideoEncodingSettings {
            quality: ExportQuality::Draft,
            ..VideoEncodingSettings::default()
        },
    );
    let balanced_out = ws.path("balanced.mp4");
    export(
        &app,
        &project_id,
        &spec(&balanced_out, 1080, 1920, 20),
        &VideoEncodingSettings {
            quality: ExportQuality::Balanced,
            ..VideoEncodingSettings::default()
        },
    );
    let draft_subme: u32 = x264_option(&draft_out, "subme").unwrap().parse().unwrap();
    assert!(
        draft_subme < default_subme,
        "draft must record a faster x264 setting (subme {draft_subme} < {default_subme})"
    );
    assert_bt709_limited(&draft_out);
    let draft_kbps = video_bitrate_kbps(&draft_out);
    let balanced_kbps = video_bitrate_kbps(&balanced_out);
    assert!(
        draft_kbps < balanced_kbps && balanced_kbps < default_kbps,
        "bitrate order draft {draft_kbps:.0} < balanced {balanced_kbps:.0} < social_high {default_kbps:.0}"
    );

    // 目標ビットレート 8000kbps: 映像の平均は 8000kbps 以下、かつ 70% 以上。
    let capped_out = ws.path("capped_8000.mp4");
    let capped_outcome = export(
        &app,
        &project_id,
        &spec(&capped_out, 1080, 1920, 20),
        &VideoEncodingSettings {
            video_bitrate_kbps: Some(8_000),
            ..VideoEncodingSettings::default()
        },
    );
    let capped_kbps = video_bitrate_kbps(&capped_out);
    assert!(
        (5_600.0..=8_000.0).contains(&capped_kbps),
        "capped average {capped_kbps:.0}kbps must be within 70%..=100% of 8000"
    );
    assert_eq!(
        capped_outcome.encoding.unwrap().video_bitrate_kbps,
        Some(8_000)
    );
    assert_eq!(
        x264_option(&capped_out, "vbv_maxrate").as_deref(),
        Some("8000")
    );
}

/// 通常の経過 1: 色の帯を静止画 2 形式・動画 2 形式で書き出し、BT.709 通常レンジで読み戻しても色が保たれる。
#[test]
fn scenario_color_bands_keep_their_colors_for_png_jpeg_and_tagged_videos() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("color");
    let app = ShitateyaApp::new();
    let (w, h) = (540, 960);
    let png = ws.path("bands.png");
    make_band_png(&png, w, h);
    let jpg = ws.path("bands.jpg");
    make_band_jpeg(&png, &jpg);
    let v709 = ws.path("bands_bt709.mp4");
    make_band_video(&png, &v709, "bt709");
    let v601 = ws.path("bands_bt601.mp4");
    make_band_video(&png, &v601, "bt601");

    let project_id = new_project(&app, w, h, 30);
    let sources = [
        ("png", &png),
        ("jpg", &jpg),
        ("v709", &v709),
        ("v601", &v601),
    ];
    for (i, (id, path)) in sources.iter().enumerate() {
        place(
            &app,
            &project_id,
            "v1",
            clip(id, path, i as u32 * 1_000, 1_000),
        );
    }
    let out = ws.path("bands_out.mp4");
    export(
        &app,
        &project_id,
        &spec(&out, w, h, 30),
        &VideoEncodingSettings::default(),
    );
    assert_bt709_limited(&out);

    let band_h = h / 6;
    let close = |a: (i32, i32, i32), b: (i32, i32, i32), tol: i32| {
        (a.0 - b.0).abs() <= tol && (a.1 - b.1).abs() <= tol && (a.2 - b.2).abs() <= tol
    };
    for (i, (label, path)) in sources.iter().enumerate() {
        let original_frame = RgbFrame::read(path, 0.0, READ_AS_RECORDED, w);
        let exported_frame = RgbFrame::read(&out, i as f64 + 0.5, READ_BACK_BT709, w);
        for (band, drawn) in BANDS.iter().enumerate() {
            let y = band as u32 * band_h + band_h / 2;
            let original = original_frame.at(w / 2, y);
            let drawn = (drawn.0 as i32, drawn.1 as i32, drawn.2 as i32);
            assert!(
                close(original, drawn, 6),
                "test material {label} band {band} should show {drawn:?}, got {original:?}"
            );
            let got = exported_frame.at(w / 2, y);
            assert!(
                close(got, original, 4),
                "{label} band {band}: source shows {original:?}, export reads back {got:?}"
            );
        }
    }
}

/// 通常の経過 4 と失敗: 20fps 素材のコマ数の扱いを選べる。静止画だけなら作品のフレームレートのまま。
#[test]
fn scenario_frame_rate_modes_for_a_20fps_source_in_a_30fps_project() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("framerate");
    let app = ShitateyaApp::new();
    let (w, h) = (360, 640);
    let source = ws.path("motion20.mp4");
    make_motion_video(&source, w, h, 20, 3.0);
    let tone = ws.path("tone.wav");
    make_sine(&tone, 0.2, 3.0);
    let project_id = new_project(&app, w, h, 30);
    place(&app, &project_id, "v1", clip("motion", &source, 0, 3_000));
    place(&app, &project_id, "a_bgm", clip("tone", &tone, 0, 3_000));

    let run = |mode: FrameRateMode, name: &str| {
        let out = ws.path(name);
        let outcome = export(
            &app,
            &project_id,
            &spec(&out, w, h, 30),
            &VideoEncodingSettings {
                quality: ExportQuality::Draft,
                frame_rate_mode: mode,
                ..VideoEncodingSettings::default()
            },
        );
        let fps = rational(&probe_value(&out, "v:0", "avg_frame_rate"));
        let frames = counted_frames(&out);
        let v_dur: f64 = probe_value(&out, "v:0", "duration").parse().unwrap();
        let a_dur: f64 = probe_value(&out, "a:0", "duration").parse().unwrap();
        assert!(
            (frames as f64 - 3.0 * fps).abs() <= 2.0,
            "{name}: {frames} frames for 3s at {fps}fps"
        );
        assert!(
            (v_dur - a_dur).abs() <= 0.1,
            "{name}: video {v_dur}s vs audio {a_dur}s"
        );
        (out, outcome, fps)
    };

    // 作品の設定どおり（既定）: 従来どおり 30fps で、およそ 3 コマに 1 回同じコマが繰り返される。
    let (project_out, _, project_fps) = run(FrameRateMode::Project, "project.mp4");
    assert!((project_fps - 30.0).abs() < 0.01);
    let dups = duplicated_frames(&project_out);
    assert!(
        (25..=35).contains(&dups),
        "project mode should repeat ~1/3 of frames, got {dups}"
    );

    // 素材に合わせる: 20fps で重複なし。
    let (match_out, match_outcome, match_fps) = run(FrameRateMode::MatchSource, "match.mp4");
    assert!(
        (match_fps - 20.0).abs() < 0.01,
        "match_source fps {match_fps}"
    );
    assert_eq!(duplicated_frames(&match_out), 0);
    let fr = match_outcome.encoding.unwrap().frame_rate;
    assert_eq!((fr.render_fps, fr.output_fps), (20, 20));
    assert!(
        fr.note.is_some(),
        "the switch from 30fps to 20fps must be reported"
    );

    // コマを混ぜる: 30fps のまま、混ぜた中間のコマが入り、重複なし。
    let (blend_out, blend_outcome, blend_fps) = run(FrameRateMode::Blend, "blend.mp4");
    assert!((blend_fps - 30.0).abs() < 0.01, "blend fps {blend_fps}");
    assert_eq!(duplicated_frames(&blend_out), 0);
    let fr = blend_outcome.encoding.unwrap().frame_rate;
    assert_eq!(
        (fr.render_fps, fr.output_fps, fr.blend_frames),
        (20, 30, true)
    );

    // 静止画だけの作品で素材に合わせるを選んでも、作品の 30fps のまま書き出し、その旨を表示する。
    let still_project = new_project(&app, w, h, 30);
    let png = ws.path("bands.png");
    make_band_png(&png, w, h);
    place(&app, &still_project, "v1", clip("still", &png, 0, 1_000));
    let still_out = ws.path("still.mp4");
    let still_outcome = export(
        &app,
        &still_project,
        &spec(&still_out, w, h, 30),
        &VideoEncodingSettings {
            quality: ExportQuality::Draft,
            frame_rate_mode: FrameRateMode::MatchSource,
            ..VideoEncodingSettings::default()
        },
    );
    assert!((rational(&probe_value(&still_out, "v:0", "avg_frame_rate")) - 30.0).abs() < 0.01);
    let note = still_outcome
        .encoding
        .unwrap()
        .frame_rate
        .note
        .unwrap_or_default();
    assert!(note.contains("動画素材がない"), "note: {note}");
}

/// コマ数の扱い（続き）: 素材が複数でフレームレートが混在する・29.97fps・明示の fps と組み合わせる場合。
#[test]
fn scenario_frame_rate_modes_with_mixed_sources_and_an_explicit_fps() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("framerate_mixed");
    let app = ShitateyaApp::new();
    let (w, h) = (320, 568);
    let slow = ws.path("motion20.mp4");
    make_motion_video(&slow, w, h, 20, 2.0);
    let ntsc = ws.path("motion2997.mp4");
    make_motion_video_at(&ntsc, w, h, "30000/1001", 2.0);
    // 作品は 24fps。20fps と 29.97fps の素材を並べる。
    let project_id = new_project(&app, w, h, 24);
    place(&app, &project_id, "v1", clip("slow", &slow, 0, 2_000));
    place(&app, &project_id, "v1", clip("ntsc", &ntsc, 2_000, 2_000));

    let run = |mode: FrameRateMode, fps: u32, name: &str| {
        let out = ws.path(name);
        let outcome = export(
            &app,
            &project_id,
            &spec(&out, w, h, fps),
            &VideoEncodingSettings {
                quality: ExportQuality::Draft,
                frame_rate_mode: mode,
                ..VideoEncodingSettings::default()
            },
        );
        let written = rational(&probe_value(&out, "v:0", "avg_frame_rate"));
        (outcome.encoding.unwrap().frame_rate, written)
    };

    // 素材に合わせる: 最も高い 29.97fps を丸めず正確な有理数（30000/1001）で書き出す。
    // 明示の 25fps より素材に合わせることを優先し、そのことを表示する。
    let (fr, written) = run(FrameRateMode::MatchSource, 25, "match_explicit.mp4");
    assert!(
        (written - 29.97).abs() < 0.01,
        "match_source wrote {written}fps"
    );
    assert_eq!((fr.render_fps, fr.output_fps), (30, 30));
    assert_eq!(
        fr.render_fps_rational.map(|r| (r.num, r.den)),
        Some((30_000, 1_001))
    );
    assert_eq!(
        fr.output_fps_rational.map(|r| (r.num, r.den)),
        Some((30_000, 1_001))
    );
    assert!((fr.source_fps.unwrap() - 29.97).abs() < 0.01);
    let note = fr.note.unwrap_or_default();
    assert!(
        note.contains("25 fps") && note.contains("29.97 fps"),
        "note: {note}"
    );

    // コマを混ぜる: 明示の 60fps が出力になり、素材（30fps）で合成してから 60fps へ混ぜる。
    let (fr, written) = run(FrameRateMode::Blend, 60, "blend_explicit.mp4");
    assert!((written - 60.0).abs() < 0.01, "blend wrote {written}fps");
    assert_eq!(
        (fr.render_fps, fr.output_fps, fr.blend_frames),
        (30, 60, true)
    );

    // 素材が出力より遅くない場合は混ぜない: 明示の 25fps は素材の 30fps 以下。
    let (fr, written) = run(FrameRateMode::Blend, 25, "blend_unneeded.mp4");
    assert!((written - 25.0).abs() < 0.01, "blend wrote {written}fps");
    assert!(!fr.blend_frames);
    assert!(fr.note.unwrap_or_default().contains("混ぜずに"));
}

/// 書き出しの最中も、出力先の既存ファイルは完成した新しいファイルに置き換わるまで元のまま読める。
#[test]
fn scenario_existing_export_stays_readable_until_the_new_one_is_complete() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("replace");
    let app = ShitateyaApp::new();
    let tone = ws.path("tone.wav");
    make_sine(&tone, 0.2, 12.0);
    let project_id = loudness_project(&app, &ws, Some(&tone));
    let out = ws.path("reel.mp4");
    fs::write(&out, b"previous export").unwrap();

    let done = std::sync::atomic::AtomicBool::new(false);
    let (seen_partial, outcome) = std::thread::scope(|scope| {
        let watcher = scope.spawn(|| {
            let mut seen_partial = false;
            while !done.load(Ordering::SeqCst) {
                let current = fs::read(&out).unwrap_or_default();
                assert_eq!(
                    current, b"previous export",
                    "the existing file was touched before the new export was complete"
                );
                seen_partial |= ws
                    .file_names()
                    .iter()
                    .any(|name| name.contains("shitateya-partial"));
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            seen_partial
        });
        let outcome = app.export_video_with_encoding(
            &project_id,
            &spec(&out, 320, 568, 30),
            &VideoEncodingSettings {
                quality: ExportQuality::Draft,
                loudness: LoudnessPreset::Social,
                ..VideoEncodingSettings::default()
            },
        );
        done.store(true, Ordering::SeqCst);
        (watcher.join().expect("watcher"), outcome)
    });
    outcome.expect("export");
    assert!(
        seen_partial,
        "the export was written beside the destination first"
    );
    assert_eq!(probe_value(&out, "v:0", "codec_name"), "h264");
    assert!(
        !ws.file_names()
            .iter()
            .any(|name| name.contains("shitateya-partial")),
        "no partial file remains after success"
    );
}

fn loudness_project(app: &ShitateyaApp, ws: &Workspace, audio: Option<&Path>) -> String {
    let project_id = new_project(app, 320, 568, 30);
    let png = ws.path("still.png");
    if !png.exists() {
        make_band_png(&png, 320, 568);
    }
    place(app, &project_id, "v1", clip("still", &png, 0, 12_000));
    if let Some(audio) = audio {
        place(app, &project_id, "a_bgm", clip("bgm", audio, 0, 12_000));
    }
    project_id
}

fn social() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        loudness: LoudnessPreset::Social,
        ..VideoEncodingSettings::default()
    }
}

fn draft() -> VideoEncodingSettings {
    VideoEncodingSettings {
        quality: ExportQuality::Draft,
        ..VideoEncodingSettings::default()
    }
}

/// 通常の経過 5・6 と失敗: 音の大きさを SNS 向けや数値の目標にそろえる。無音は増幅しない。指定は残らない。
#[test]
fn scenario_loudness_targets_are_met_in_the_written_file() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("loudness");
    let app = ShitateyaApp::new();
    let quiet = ws.path("quiet_sine.wav");
    make_sine(&quiet, 0.05, 12.0);
    let clicky = ws.path("peaky.wav");
    make_peaky(&clicky, 12.0);
    let click_dominated = ws.path("click_dominated.wav");
    make_click_dominated(&click_dominated, 12.0);
    let near_silent = ws.path("near_silent.wav");
    make_sine(&near_silent, 0.000_01, 12.0);

    // 小さな正弦波: 指定なしの書き出しを別に測っておく。
    let quiet_project = loudness_project(&app, &ws, Some(&quiet));
    let off_out = ws.path("quiet_off.mp4");
    let off_outcome = export(
        &app,
        &quiet_project,
        &spec(&off_out, 320, 568, 30),
        &draft(),
    );
    let (off_i, _) = ebur128(&off_out);
    assert!(
        (-52.0..=-44.0).contains(&off_i),
        "quiet source should be about -48 LUFS, got {off_i}"
    );
    assert_eq!(
        off_outcome.encoding.unwrap().loudness.status,
        LoudnessStatus::Off
    );

    let social_out = ws.path("quiet_social.mp4");
    let social_outcome = export(
        &app,
        &quiet_project,
        &spec(&social_out, 320, 568, 30),
        &social(),
    );
    let (i, tp) = ebur128(&social_out);
    assert!(
        (i - -14.0).abs() <= 1.0,
        "integrated {i} LUFS must be -14 ±1"
    );
    assert!(tp <= -1.0, "true peak {tp} dBTP must be <= -1");
    assert_eq!(probe_value(&social_out, "a:0", "sample_rate"), "48000");
    assert_eq!(probe_value(&social_out, "a:0", "channels"), "2");
    let loud = social_outcome.encoding.unwrap().loudness;
    assert_eq!(loud.status, LoudnessStatus::Normalized);
    let before = loud.measured_before.expect("measured before");
    assert!(
        (before.integrated_lufs - off_i).abs() <= 0.5,
        "reported before {} vs independently measured {off_i}",
        before.integrated_lufs
    );
    let after = loud.measured_output.expect("measured output");
    assert!(
        (after.integrated_lufs - i).abs() <= 0.3,
        "reported {} vs {i}",
        after.integrated_lufs
    );
    assert_eq!(loud.target_reached, Some(true));

    // ピークの高いクリック混じりの音でも、真のピークを守りつつ目標にそろう。
    let clicky_project = loudness_project(&app, &ws, Some(&clicky));
    let clicky_out = ws.path("clicky_social.mp4");
    let clicky_outcome = export(
        &app,
        &clicky_project,
        &spec(&clicky_out, 320, 568, 30),
        &social(),
    );
    let (ci, ctp) = ebur128(&clicky_out);
    assert!(
        (ci - -14.0).abs() <= 1.0,
        "clicky integrated {ci} LUFS must be -14 ±1"
    );
    assert!(ctp <= -1.0, "clicky true peak {ctp} dBTP must be <= -1");
    let cl = clicky_outcome.encoding.unwrap().loudness;
    assert_eq!(cl.target_reached, Some(true));
    assert!((cl.measured_output.unwrap().true_peak_dbtp - ctp).abs() <= 0.3);

    // 音の大半がクリックの素材: 真のピークを優先し、届かなかったことと実測値を表示する。
    let dominated_project = loudness_project(&app, &ws, Some(&click_dominated));
    let dominated_out = ws.path("click_dominated_social.mp4");
    let dominated_outcome = export(
        &app,
        &dominated_project,
        &spec(&dominated_out, 320, 568, 30),
        &social(),
    );
    let (di, dtp) = ebur128(&dominated_out);
    assert!(dtp <= -1.0, "true peak {dtp} dBTP must still be <= -1");
    let dl = dominated_outcome.encoding.unwrap().loudness;
    assert_eq!(dl.target_reached, Some((di - -14.0).abs() <= 1.0));
    assert!(
        di < -15.0,
        "this source cannot reach -14 LUFS without clipping (got {di})"
    );
    assert_eq!(dl.target_reached, Some(false));
    assert!(dl.note.unwrap_or_default().contains("真のピークを優先"));
    let dout = dl.measured_output.expect("measured output");
    assert!(
        (dout.integrated_lufs - di).abs() <= 0.3,
        "reported {} vs {di}",
        dout.integrated_lufs
    );

    // 数値の目標（loudness は off のまま）: -16 LUFS・-2 dBTP。
    let custom_out = ws.path("quiet_custom.mp4");
    export(
        &app,
        &quiet_project,
        &spec(&custom_out, 320, 568, 30),
        &VideoEncodingSettings {
            quality: ExportQuality::Draft,
            loudness_target_lufs: Some(-16.0),
            true_peak_dbtp: Some(-2.0),
            ..VideoEncodingSettings::default()
        },
    );
    let (ui, utp) = ebur128(&custom_out);
    assert!(
        (ui - -16.0).abs() <= 1.0,
        "custom integrated {ui} must be -16 ±1"
    );
    assert!(utp <= -2.0, "custom true peak {utp} must be <= -2");

    // 指定が作品に残らない: もう一度指定なしで書き出すと、最初の指定なしと同じ大きさ。
    let again_out = ws.path("quiet_off_again.mp4");
    export(
        &app,
        &quiet_project,
        &spec(&again_out, 320, 568, 30),
        &draft(),
    );
    let (again_i, _) = ebur128(&again_out);
    assert!(
        (again_i - off_i).abs() <= 0.1,
        "re-export {again_i} vs first {off_i}"
    );

    // ほぼ無音: 失敗せず、増幅せず、そろえなかった理由を表示する。
    let silent_project = loudness_project(&app, &ws, Some(&near_silent));
    let silent_out = ws.path("silent_social.mp4");
    let silent_outcome = export(
        &app,
        &silent_project,
        &spec(&silent_out, 320, 568, 30),
        &social(),
    );
    let (si, _) = ebur128(&silent_out);
    assert!(
        si <= -70.0,
        "near-silent audio must not be amplified, got {si}"
    );
    let sl = silent_outcome.encoding.unwrap().loudness;
    assert_eq!(sl.status, LoudnessStatus::Skipped);
    assert!(sl.note.is_some());

    // 音のトラックがない作品: 音なしで書き出し、そろえなかった理由を表示する。
    let mute_project = loudness_project(&app, &ws, None);
    let mute_out = ws.path("no_audio_social.mp4");
    let mute_outcome = export(
        &app,
        &mute_project,
        &spec(&mute_out, 320, 568, 30),
        &social(),
    );
    assert!(
        probe_value(&mute_out, "a:0", "codec_name").is_empty(),
        "no audio stream expected"
    );
    assert_eq!(
        mute_outcome.encoding.unwrap().loudness.status,
        LoudnessStatus::Skipped
    );
}

/// 維持すべき状態: 字幕の焼き込みと別版（music_only）を、新しい既定値と音の指定を付けたまま書き出せる。
#[test]
fn scenario_subtitles_and_music_only_version_keep_working_with_social_loudness() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("subtitles");
    let app = ShitateyaApp::new();
    let bgm = ws.path("bgm.wav");
    make_sine(&bgm, 0.05, 12.0);
    let voice = ws.path("voice.wav");
    make_peaky(&voice, 12.0);
    let project_id = loudness_project(&app, &ws, Some(&bgm));
    place(
        &app,
        &project_id,
        "a_ambient",
        clip("voice", &voice, 0, 12_000),
    );
    app.upsert_subtitle_cue(
        &project_id,
        "sub_1",
        SubtitleCue {
            id: "cue".to_string(),
            start_ms: 1_000,
            end_ms: 11_000,
            text: "SAMPLE CAPTION".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "scenario",
    )
    .expect("subtitle cue");

    let mut with_subs = spec(&ws.path("music_only_subs.mp4"), 320, 568, 30);
    with_subs.include_subtitles = true;
    with_subs.mix_preset = AudioMixPreset::MusicOnly;
    let outcome = export(&app, &project_id, &with_subs, &social());
    let out = PathBuf::from(&with_subs.output_path);
    let (i, tp) = ebur128(&out);
    assert!(
        (i - -14.0).abs() <= 1.0,
        "music_only integrated {i} must be -14 ±1"
    );
    assert!(tp <= -1.0, "music_only true peak {tp} must be <= -1");
    assert_bt709_limited(&out);
    // 字幕は映像へ焼き込むだけにし、二重表示の原因になる文字だけの字幕ストリームは入れない（Issue #62）。
    assert_eq!(probe_value(&out, "s:0", "codec_name"), "");
    assert!(outcome.subtitles_burned_in);

    let mut without_subs = spec(&ws.path("music_only_plain.mp4"), 320, 568, 30);
    without_subs.mix_preset = AudioMixPreset::MusicOnly;
    export(&app, &project_id, &without_subs, &social());
    let plain = PathBuf::from(&without_subs.output_path);
    let captioned = RgbFrame::read(&out, 5.0, READ_BACK_BT709, 320);
    let uncaptioned = RgbFrame::read(&plain, 5.0, READ_BACK_BT709, 320);
    let differs = (0..568).any(|y| (0..320).any(|x| captioned.at(x, y) != uncaptioned.at(x, y)));
    assert!(differs, "burned-in caption must change the picture");
}

/// 失敗: 範囲外の指定と途中の失敗では、半端なファイルを残さず、既存の同名ファイルも変えない。
#[test]
fn scenario_invalid_settings_and_failed_exports_leave_existing_files_untouched() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("failures");
    let app = ShitateyaApp::new();
    let broken = ws.path("broken.wav");
    fs::write(&broken, b"this is not audio").unwrap();
    let project_id = loudness_project(&app, &ws, Some(&broken));
    let out = ws.path("existing.mp4");
    fs::write(&out, b"previous export").unwrap();
    let before_names = ws.file_names();

    let invalid = [
        VideoEncodingSettings {
            crf: Some(52),
            ..VideoEncodingSettings::default()
        },
        VideoEncodingSettings {
            video_bitrate_kbps: Some(0),
            ..VideoEncodingSettings::default()
        },
        VideoEncodingSettings {
            true_peak_dbtp: Some(1.0),
            ..VideoEncodingSettings::default()
        },
    ];
    for settings in &invalid {
        let err = app
            .export_video_with_encoding(&project_id, &spec(&out, 320, 568, 30), settings)
            .expect_err("invalid settings must be rejected");
        assert!(err.to_string().contains("must be"), "reason: {err}");
    }

    // 壊れた音の素材: 一時ファイルを置いた後に、音の測定（または符号化）で失敗する。
    // それでも既存のファイルは変わらず、一時ファイルも残らない。
    let err = app
        .export_video_with_encoding(&project_id, &spec(&out, 320, 568, 30), &social())
        .expect_err("broken source must fail");
    assert!(!err.to_string().is_empty());
    let err = app
        .export_video_with_encoding(&project_id, &spec(&out, 320, 568, 30), &draft())
        .expect_err("broken source must fail without loudness too");
    assert!(!err.to_string().is_empty());

    assert_eq!(fs::read(&out).unwrap(), b"previous export");
    assert_eq!(
        ws.file_names(),
        before_names,
        "no partial or temporary files remain"
    );
}

/// 失敗: 書き出し先がフォルダ・読み取り専用のファイルなら、長い処理の前に理由付きで断る。
/// シンボリックリンクはリンクを残したまま、リンク先の実体を置き換える。
#[test]
fn scenario_output_destination_is_checked_before_encoding() {
    if !media_tools_available() {
        return;
    }
    let ws = Workspace::new("destination");
    let app = ShitateyaApp::new();
    let tone = ws.path("tone.wav");
    make_sine(&tone, 0.2, 12.0);
    let project_id = loudness_project(&app, &ws, Some(&tone));

    let folder = ws.path("folder.mp4");
    fs::create_dir_all(&folder).unwrap();
    let readonly = ws.path("readonly.mp4");
    fs::write(&readonly, b"keep me").unwrap();
    let mut perms = fs::metadata(&readonly).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(&readonly, perms).unwrap();
    let before_names = ws.file_names();

    for (target, reason) in [
        (folder.clone(), "フォルダ"),
        (
            PathBuf::from(format!("{}/", ws.path("slash").display())),
            "ファイル名",
        ),
        (readonly.clone(), "読み取り専用"),
    ] {
        let err = app
            .export_video_with_encoding(&project_id, &spec(&target, 320, 568, 30), &social())
            .expect_err("unusable destination must be refused");
        let message = err.to_string();
        assert!(message.contains(reason), "reason in: {message}");
        assert!(
            message.contains(&*target.to_string_lossy()),
            "path in: {message}"
        );
    }
    assert_eq!(fs::read(&readonly).unwrap(), b"keep me");
    assert!(folder.is_dir());
    assert_eq!(ws.file_names(), before_names, "nothing is left behind");

    #[cfg(unix)]
    {
        let real = ws.path("real.mp4");
        fs::write(&real, b"old").unwrap();
        let link = ws.path("link.mp4");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        app.export_video_with_encoding(&project_id, &spec(&link, 320, 568, 30), &draft())
            .expect("export through a symlink");
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "the link itself stays a link"
        );
        assert_eq!(probe_value(&real, "v:0", "codec_name"), "h264");
    }

    let mut perms = fs::metadata(&readonly).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    perms.set_readonly(false);
    fs::set_permissions(&readonly, perms).unwrap();
}
