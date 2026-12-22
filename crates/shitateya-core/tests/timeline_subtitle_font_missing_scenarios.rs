//! 利用者シナリオ: 字幕を描ける書体が端末に 1 つも無いとき、字幕の無い絵を成功として返さない（Issue #62）。
//!
//! 正本: `docs/system/scenarios/timeline-subtitle-preview-export-parity.md` の約束 5
//!
//! 書体の一覧はプロセスで 1 度だけ読み込むため、`SHITATEYA_FONT_DIRS` を空のフォルダへ向けた
//! 状態をこのテストバイナリだけで作る（他のシナリオの書体には影響させない）。

use std::fs;

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, SubtitleCue,
    SubtitleStyle, TimelineClip, VideoExportSpec,
};

#[test]
fn scenario_subtitles_without_any_usable_font_fail_instead_of_disappearing() {
    let work_dir =
        std::env::temp_dir().join(format!("shitateya_subtitle_nofont_{}", std::process::id()));
    let _ = fs::remove_dir_all(&work_dir);
    let empty_font_dir = work_dir.join("fonts");
    fs::create_dir_all(&empty_font_dir).expect("font dir");
    // このテストバイナリはこの 1 本のテストだけを持つため、環境変数の差し替えは他へ漏れない。
    std::env::set_var("SHITATEYA_FONT_DIRS", &empty_font_dir);

    let background = work_dir.join("bg.png");
    RgbaImage::from_pixel(360, 640, Rgba([0x33, 0x66, 0x99, 0xff]))
        .save(&background)
        .expect("background png");

    let app = ShitateyaApp::new();
    let pid = app
        .create_project(
            "書体の無い端末".to_string(),
            CanvasSpec {
                width: 360,
                height: 640,
                fps: 30,
                background_hex: "#000000".to_string(),
            },
            "gui",
        )
        .expect("project created")
        .document
        .id;
    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "bg".to_string(),
            name: "背景".to_string(),
            source_path: background.to_string_lossy().to_string(),
            start_ms: 0,
            duration_ms: 2_000,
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
        },
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("background clip added");
    app.upsert_subtitle_cue(
        &pid,
        "sub_1",
        SubtitleCue {
            id: "s1".to_string(),
            start_ms: 0,
            end_ms: 2_000,
            text: "今夜の主役は、あなた。".to_string(),
            style: SubtitleStyle::default(),
            karaoke: None,
        },
        "gui",
    )
    .expect("subtitle cue upserted");

    let preview = app.render_timeline_frame(&pid, 1_000, None);
    let preview_error = preview.expect_err("字幕を描けないのに確認用静止画が成功として返った");
    assert!(
        preview_error.to_string().contains("フォント"),
        "確認用静止画のエラーが書体の不足を伝えていない: {preview_error}"
    );

    let output = work_dir.join("out.mp4");
    let exported = app.export_video(
        &pid,
        &VideoExportSpec {
            output_path: output.to_string_lossy().to_string(),
            width: 360,
            height: 640,
            fps: 30,
            mix_preset: AudioMixPreset::FullMix,
            include_subtitles: true,
        },
    );
    let export_error = exported.expect_err("字幕を描けないのに書き出しが成功として返った");
    assert!(
        export_error.to_string().contains("フォント"),
        "書き出しのエラーが書体の不足を伝えていない: {export_error}"
    );
    assert!(!output.exists(), "字幕の無い動画が書き出されている");

    let _ = fs::remove_dir_all(&work_dir);
}
