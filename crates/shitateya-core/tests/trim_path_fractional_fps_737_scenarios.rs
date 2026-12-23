//! 利用者シナリオ: 端数付きフレームレートの長尺作品で、描き進む線と先端印（パスのトリミング）が
//! 背景映像の切り替え位置から遅れずに同期する（Issue #737）。
//!
//! 正本: `docs/system/scenarios/trim-path-fractional-fps-737.md`

use std::fs;
use std::path::{Path, PathBuf};

use image::{Rgb, RgbImage, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    evaluate_trim_path_at_ms_rational, trim_paths_active_frame_span_rational, AudioMixPreset,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind, RationalFps, TimelineClip,
    TimelineRenderPlan, TrimPathAnchor, TrimPathLineCap, TrimPathLineJoin, TrimPathMarkerKind,
    TrimPathMarkerSpec, TrimPathOverlay, VideoExportSpec,
};

const WIDTH: u32 = 320;
const HEIGHT: u32 = 180;
const BG_HEX: &str = "#10141e";
const CLIP_BG_RGB: [u8; 3] = [0x1e, 0x3a, 0x5f];
const TEN_MIN_MS: u32 = 600_000;
const ONE_HOUR_MS: u32 = 3_600_000;
const OVERLAY_DURATION_MS: u32 = 1_000;

fn write_solid_png(dir: &Path, name: &str, rgb: [u8; 3]) -> PathBuf {
    let path = dir.join(name);
    let mut img = RgbImage::new(WIDTH, HEIGHT);
    for px in img.pixels_mut() {
        *px = Rgb(rgb);
    }
    img.save(&path).expect("save solid png");
    path
}

fn make_overlay(id: &str, start_ms: u32, duration_ms: u32) -> TrimPathOverlay {
    TrimPathOverlay {
        id: id.to_string(),
        name: "強調ルート線".to_string(),
        enabled: true,
        start_ms,
        duration_ms,
        draw_duration_ms: Some(duration_ms),
        trim_start_pct: 0.0,
        trim_end_pct: 1.0,
        easing: EasingKind::Linear,
        anchors: vec![
            TrimPathAnchor::corner(0.12, 0.52),
            TrimPathAnchor::corner(0.88, 0.52),
        ],
        closed: false,
        stroke_color_hex: "#facc15".to_string(),
        stroke_width_px: 8.0,
        line_cap: TrimPathLineCap::Round,
        line_join: TrimPathLineJoin::Round,
        opacity: 1.0,
        dashed: false,
        dash_length_px: 16.0,
        dash_gap_px: 10.0,
        marker: TrimPathMarkerSpec {
            kind: TrimPathMarkerKind::Arrow,
            size_px: 26.0,
            color_hex: "#ef4444".to_string(),
            border_color_hex: None,
            image_path: None,
            orient_to_path: true,
            rotation_offset_deg: 0.0,
            visible_at_start: true,
        },
    }
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory(bytes)
        .expect("decode preview png")
        .to_rgba8()
}

fn count_accent_pixels(img: &RgbaImage) -> usize {
    img.pixels()
        .filter(|px| {
            let [r, g, b, _] = px.0;
            // 黄色ストローク (#facc15) または赤色先端印 (#ef4444)
            (r > 180 && g > 140 && b < 100) || (r > 180 && g < 110 && b < 110)
        })
        .count()
}

fn psnr_db(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum_sq = 0.0_f64;
    let total = (a.width() * a.height() * 3) as f64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa.0[c]) - f64::from(pb.0[c]);
            sum_sq += d * d;
        }
    }
    if sum_sq == 0.0 {
        return 99.90;
    }
    let mse = sum_sq / total;
    (10.0 * (255.0_f64 * 255.0_f64 / mse).log10()).min(99.90)
}

fn setup_fractional_project(
    bg_path: &Path,
    start_ms: u32,
    duration_ms: u32,
) -> (ShitateyaApp, String, RationalFps) {
    let app = ShitateyaApp::new();
    let rate = RationalFps::FPS_23_976;
    let project = app
        .create_project(
            "端数fps長尺パストリミング同期".to_string(),
            CanvasSpec {
                width: WIDTH,
                height: HEIGHT,
                fps: 24,
                background_hex: BG_HEX.to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = project.document.id.clone();

    let mut tl = app.get_timeline(&pid).expect("get timeline");
    tl.fps = 24;
    tl.fps_num = Some(rate.num);
    tl.fps_den = Some(rate.den);
    app.timeline_flows()
        .restore_timeline(tl)
        .expect("set 23.976fps");

    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "bg_clip".to_string(),
            name: "背景カット".to_string(),
            source_path: bg_path.to_string_lossy().to_string(),
            start_ms,
            duration_ms,
            source_in_ms: 0,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db: 0.0,
            audio_gain_db: 0.0,
            muted: true,
            fade_in_ms: 0,
            fade_out_ms: 0,
            fit_mode: None,
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add background clip");

    app.upsert_trim_path(&pid, make_overlay("tp_sync", start_ms, duration_ms), "gui")
        .expect("upsert trim path");

    (app, pid, rate)
}

#[test]
fn scenario_trim_path_fractional_fps_10min_and_1hour_sync() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_trim_path_737_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("create work dir");
    let bg_png = write_solid_png(&work_dir, "clip_bg.png", CLIP_BG_RGB);
    let dump_dir = std::env::var("DUMP_TRIM_737_DIR").ok().map(PathBuf::from);
    if let Some(ref dir) = dump_dir {
        fs::create_dir_all(dir).expect("create dump dir");
    }

    // 1. 10分地点（600,000ms〜601,000ms, 23.976fps）
    let (app, pid, rate) = setup_fractional_project(&bg_png, TEN_MIN_MS, OVERLAY_DURATION_MS);
    let tl = app.get_timeline(&pid).expect("get timeline");
    let tp = &tl.trim_paths[0];

    let clip = &tl.tracks.iter().find(|t| t.id == "v1").unwrap().clips[0];
    let clip_start = rate.time_ms_to_frame(clip.start_ms);
    let clip_end = clip_start + rate.duration_ms_to_frame_count(clip.duration_ms);
    assert_eq!((clip_start, clip_end), (14_386, 14_410));

    let tp_start = tp.start_frame_index_rational(rate);
    let tp_end = tp.end_frame_index_rational(rate);
    let tp_done = tp.completion_frame_index_rational(rate);
    assert_eq!(tp_start, clip_start);
    assert_eq!(tp_end, clip_end);
    assert_eq!(tp_done, clip_end - 1);

    let f_before = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, clip_start - 1, None)
            .expect("frame before")
            .bytes,
    );
    let f_start = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, clip_start, None)
            .expect("frame start")
            .bytes,
    );
    let f_mid = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, clip_start + 12, None)
            .expect("frame mid")
            .bytes,
    );
    let f_done = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, clip_end - 1, None)
            .expect("frame done")
            .bytes,
    );
    let f_after = decode_png_rgba(
        &app.render_timeline_frame_at_index(&pid, clip_end, None)
            .expect("frame after")
            .bytes,
    );

    if let Some(ref dir) = dump_dir {
        f_start.save(dir.join("start_14386.png")).unwrap();
        f_mid.save(dir.join("mid_14398.png")).unwrap();
        f_done.save(dir.join("done_14409.png")).unwrap();
        f_after.save(dir.join("after_14410.png")).unwrap();
    }
    println!(
        "AFTER_10MIN: start_14386_px={} mid_14398_px={} done_14409_px={} after_14410_px={}",
        count_accent_pixels(&f_start),
        count_accent_pixels(&f_mid),
        count_accent_pixels(&f_done),
        count_accent_pixels(&f_after),
    );

    assert_eq!(
        count_accent_pixels(&f_before),
        0,
        "開始前コマに線が出ないこと"
    );
    assert!(
        count_accent_pixels(&f_start) > 100,
        "10分地点の先頭コマ(14386)に線・先端印が描画されること"
    );
    assert!(
        count_accent_pixels(&f_mid) > count_accent_pixels(&f_start),
        "中間コマ(14398)で線が描き進んでいること"
    );
    assert!(
        count_accent_pixels(&f_done) > count_accent_pixels(&f_mid),
        "完了コマ(14409)で終点まで描き切られていること"
    );
    assert_eq!(
        count_accent_pixels(&f_after),
        0,
        "終了直後コマ(14410)に線・先端印が残らないこと"
    );

    // 書き出し計画の filter_complex が同じ有理数コマ区間を使うこと
    let export_spec = VideoExportSpec {
        output_path: work_dir.join("out.mp4").to_string_lossy().to_string(),
        width: WIDTH,
        height: HEIGHT,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let plan = TimelineRenderPlan::from_sequence(&tl, &export_spec).expect("render plan");
    assert_eq!(
        trim_paths_active_frame_span_rational(&plan.trim_paths, plan.rational_fps()),
        Some((clip_start, clip_end))
    );
    let filter_complex = plan.build_video_filter_complex_with_trim_paths(&[], &[], Some(1));
    let expected_start_sec = (clip_start as f64) / rate.as_f64();
    let expected_pts = format!("setpts=PTS+{expected_start_sec:.6}/TB[trim_path_ov]");
    assert!(
        filter_complex.contains(&expected_pts),
        "expected {expected_pts} in filter_complex:\n{filter_complex}"
    );
    println!(
        "AFTER_FC_PTS={}",
        filter_complex
            .split(';')
            .find(|s| s.contains("trim_path_ov"))
            .unwrap_or("none")
    );

    // 同一時刻の参照チェック（整数24fps相当の誤った値ではないこと）
    let mut ref_bg = RgbaImage::new(WIDTH, HEIGHT);
    for px in ref_bg.pixels_mut() {
        *px = image::Rgba([CLIP_BG_RGB[0], CLIP_BG_RGB[1], CLIP_BG_RGB[2], 255]);
    }
    assert!(
        psnr_db(&f_start, &ref_bg) < 35.0,
        "先頭コマは背景のみではなく線と先端印を含むこと"
    );

    // 1b. 短尺の 23.976fps 実 FFmpeg MP4 書き出しとプレビュー PNG の一致確認
    let (mp4_app, mp4_pid, mp4_rate) = setup_fractional_project(&bg_png, 0, OVERLAY_DURATION_MS);
    let mp4_path = work_dir.join("trim_23976.mp4");
    let outcome = mp4_app
        .export_video(
            &mp4_pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width: WIDTH,
                height: HEIGHT,
                fps: 24,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
        )
        .expect("export 23.976fps trim path mp4");
    assert!(outcome.executed_ffmpeg);
    assert!(mp4_path.is_file());
    let mid_idx = 12_u64;
    let extracted_png = work_dir.join("mp4_mid.png");
    let extract_status = std::process::Command::new("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-i",
            &mp4_path.to_string_lossy(),
            "-vf",
            &format!("select=eq(n\\,{mid_idx})"),
            "-vsync",
            "0",
            "-frames:v",
            "1",
            &extracted_png.to_string_lossy(),
        ])
        .status()
        .expect("extract mp4 frame");
    assert!(extract_status.success());
    let mp4_mid = image::open(&extracted_png)
        .expect("open extracted mp4 frame")
        .to_rgba8();
    let preview_mid = decode_png_rgba(
        &mp4_app
            .render_timeline_frame_at_index(&mp4_pid, mid_idx, None)
            .expect("preview mid")
            .bytes,
    );
    let parity_psnr = psnr_db(&preview_mid, &mp4_mid);
    println!(
        "PARITY_23976_MP4_MID: preview_px={} mp4_px={} psnr={:.2}dB rate={}",
        count_accent_pixels(&preview_mid),
        count_accent_pixels(&mp4_mid),
        parity_psnr,
        mp4_rate.ffmpeg_rate_string()
    );
    assert!(
        parity_psnr >= 30.0,
        "23.976fps MP4 とプレビュー PNG の PSNR が十分高いこと: {parity_psnr:.2}dB"
    );

    // 2. 1時間地点（3,600,000ms〜3,601,000ms, 23.976fps）
    let tp_1h = make_overlay("tp_1h", ONE_HOUR_MS, OVERLAY_DURATION_MS);
    assert_eq!(tp_1h.start_frame_index_rational(rate), 86_314);
    assert_eq!(tp_1h.end_frame_index_rational(rate), 86_338);
    assert_eq!(tp_1h.completion_frame_index_rational(rate), 86_337);
    assert!(
        evaluate_trim_path_at_ms_rational(&tp_1h, ONE_HOUR_MS, rate, WIDTH, HEIGHT).is_some(),
        "1時間地点開始時刻で評価が返ること"
    );
    assert!(
        evaluate_trim_path_at_ms_rational(
            &tp_1h,
            ONE_HOUR_MS + OVERLAY_DURATION_MS,
            rate,
            WIDTH,
            HEIGHT
        )
        .is_none(),
        "1時間地点終了時刻で非表示になること"
    );

    // 3. 整数フレームレート（24fps / 30fps）の回帰確認
    for int_fps in [24_u32, 30_u32] {
        let int_rate = RationalFps::from_integer(int_fps);
        assert_eq!(
            tp.start_frame_index_rational(int_rate),
            tp.start_frame_index(int_fps)
        );
        assert_eq!(
            tp.end_frame_index_rational(int_rate),
            tp.end_frame_index(int_fps)
        );
        assert_eq!(
            tp.completion_frame_index_rational(int_rate),
            tp.completion_frame_index(int_fps)
        );
    }

    let _ = fs::remove_dir_all(&work_dir);
}
