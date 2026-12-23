//! 利用者シナリオ: 縦長ぼかし背景自動変換での連番画像・元フレームレート引き継ぎ（Issue #757）。
//!
//! 正本: `docs/system/scenarios/aspect-reframe-blurfill-mirror-757.md`

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use image::{Rgb, RgbImage, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    build_reframed_sequence_for_variant, ClipColorAdjustment, ClipPlacementMode, ClipTransform,
    GapPolicy, ImageSequenceClipSpec, RationalFps, TimelineClip, VideoAspectReframeMode,
    VideoVariantTargetSpec, BLUR_FILL_TRACK_ID,
};

const SRC_W: u32 = 320;
const SRC_H: u32 = 180;
const DST_W: u32 = 180;
const DST_H: u32 = 320;

fn write_solid_png(dir: &Path, name: &str, rgb: [u8; 3]) -> PathBuf {
    let path = dir.join(name);
    let img = RgbImage::from_pixel(SRC_W, SRC_H, Rgb(rgb));
    img.save(&path).expect("save png");
    path
}

fn avg_rgb_rect(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> (f64, f64, f64) {
    let mut sr = 0.0;
    let mut sg = 0.0;
    let mut sb = 0.0;
    let mut n = 0.0;
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y).0;
            sr += f64::from(p[0]);
            sg += f64::from(p[1]);
            sb += f64::from(p[2]);
            n += 1.0;
        }
    }
    (sr / n, sg / n, sb / n)
}

#[test]
fn scenario_blur_fill_mirrors_image_sequence_and_source_fps() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_reframe_757_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("mkdir");

    let f0 = write_solid_png(&work_dir, "cel_0001.png", [0x1d, 0x4e, 0xd8]); // 青
    let f1 = write_solid_png(&work_dir, "cel_0002.png", [0x16, 0xa3, 0x4a]); // 緑
    let f2 = write_solid_png(&work_dir, "cel_0003.png", [0xf5, 0x9e, 0x0b]); // 橙
    let f3 = write_solid_png(&work_dir, "cel_0004.png", [0xdc, 0x26, 0x26]); // 赤

    let mut frames = BTreeMap::new();
    frames.insert(1, f0.to_string_lossy().into_owned());
    frames.insert(2, f1.to_string_lossy().into_owned());
    frames.insert(3, f2.to_string_lossy().into_owned());
    frames.insert(4, f3.to_string_lossy().into_owned());

    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "縦長ぼかし背景連動".to_string(),
            CanvasSpec {
                width: SRC_W,
                height: SRC_H,
                fps: 10,
                background_hex: "#10141e".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = snap.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "seq_clip".to_string(),
            name: "連番カット".to_string(),
            source_path: f0.to_string_lossy().into_owned(),
            start_ms: 0,
            duration_ms: 400,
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
    .expect("add seq clip");

    let mut tl_seq = app.get_timeline(&pid).expect("get tl");
    tl_seq.clip_image_sequences.insert(
        "seq_clip".to_string(),
        ImageSequenceClipSpec {
            prefix: "cel_".to_string(),
            pad_width: 4,
            start_number: 1,
            end_number: 4,
            frames,
            missing_indices: Vec::new(),
            gap_policy: GapPolicy::HoldPrevious,
            substitute_path: None,
        },
    );
    app.timeline_flows()
        .restore_timeline(tl_seq)
        .expect("set image sequence");

    let fps_60 = RationalFps::from_integer(60);
    app.set_clip_source_fps(&pid, "seq_clip", Some(fps_60), "gui")
        .expect("set source fps");

    let source_tl = app.get_timeline(&pid).expect("get source tl");
    let target = VideoVariantTargetSpec {
        id: "shorts_9_16".to_string(),
        label: "縦長 9:16".to_string(),
        width: DST_W,
        height: DST_H,
        reframe_mode: VideoAspectReframeMode::BlurFill,
        subtitle_safe_reflow: false,
        output_suffix: "9x16".to_string(),
    };
    let reframed = build_reframed_sequence_for_variant(&source_tl, &target);

    let bg_id = format!("{BLUR_FILL_TRACK_ID}_v1_seq_clip");
    let has_bg_seq = reframed.clip_image_sequence(&bg_id).is_some();
    let bg_source_fps = reframed.clip_source_fps(&bg_id);
    println!("BG_HAS_IMAGE_SEQ={has_bg_seq} BG_SOURCE_FPS={bg_source_fps:?}");

    // 3コマ目（time_ms=300ms、前景は赤 #dc2626）を実プレビュー描画
    let preview_app = ShitateyaApp::new();
    let preview_snap = preview_app
        .create_project(
            "縦長ぼかし背景プレビュー".to_string(),
            CanvasSpec {
                width: DST_W,
                height: DST_H,
                fps: 10,
                background_hex: "#10141e".to_string(),
            },
            "gui",
        )
        .expect("create preview project");
    let ppid = preview_snap.document.id.clone();
    let mut tl_to_restore = reframed.clone();
    tl_to_restore.project_id = ppid.clone();
    preview_app
        .timeline_flows()
        .restore_timeline(tl_to_restore)
        .expect("restore reframed");

    let rendered = preview_app
        .render_timeline_frame_at_index(&ppid, 3, None)
        .expect("render frame 3");
    let img = image::load_from_memory(&rendered.bytes)
        .expect("decode png")
        .to_rgba8();

    if let Ok(dump_dir) = std::env::var("DUMP_REFRAME_757_DIR") {
        let dir = PathBuf::from(dump_dir);
        fs::create_dir_all(&dir).expect("mkdir dump");
        img.save(dir.join("frame3_9x16.png")).expect("save frame3");
    }

    let bg_top = avg_rgb_rect(&img, 40, 20, 140, 80);
    let fg_mid = avg_rgb_rect(&img, 40, 140, 140, 180);
    println!(
        "FRAME3_BG_TOP=({:.1},{:.1},{:.1}) FRAME3_FG_MID=({:.1},{:.1},{:.1})",
        bg_top.0, bg_top.1, bg_top.2, fg_mid.0, fg_mid.1, fg_mid.2
    );

    assert!(has_bg_seq, "ぼかし背景層に連番画像情報が引き継がれること");
    assert_eq!(
        bg_source_fps,
        Some(fps_60),
        "ぼかし背景層に元の撮影フレームレートが引き継がれること"
    );
    assert!(
        fg_mid.0 > fg_mid.2 + 100.0,
        "前景は赤系であること: {fg_mid:?}"
    );
    assert!(
        bg_top.0 > bg_top.2 + 60.0,
        "ぼかし背景も前景と同じ赤系に連動すること（青で固定されないこと）: {bg_top:?}"
    );
    // 非破壊確認
    assert_eq!(
        source_tl.tracks.len(),
        app.get_timeline(&pid).unwrap().tracks.len()
    );

    let _ = fs::remove_dir_all(&work_dir);
}
