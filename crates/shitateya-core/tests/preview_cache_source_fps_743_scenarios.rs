//! 利用者シナリオ: 混在フレームレート素材の確認用キャッシュ整合（Issue #743）。
//!
//! 正本: `docs/system/scenarios/preview-cache-source-fps-743.md`

use std::collections::BTreeMap;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    slice_sequence_for_preview_segment, AudioMixPreset, ClipColorAdjustment, ClipPlacementMode,
    ClipTrackMatteSpec, ClipTransform, PreviewCachePlanner, PreviewCacheSegmentState, RationalFps,
    TimelineClip, TimelineRenderPlan, TimelineTrack, TrackKind, TrackMatteMode, VideoExportSpec,
};

const WIDTH: u32 = 320;
const HEIGHT: u32 = 180;

fn make_clip(id: &str, name: &str, path: &str, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: path.to_string(),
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
    }
}

fn segment_hashes(app: &ShitateyaApp, pid: &str) -> (String, String) {
    let seq = app.get_timeline(pid).expect("get timeline");
    let plan = PreviewCachePlanner::build_plan(
        &seq,
        WIDTH,
        HEIGHT,
        Some("#10141e"),
        2_000,
        &BTreeMap::new(),
        |_| PreviewCacheSegmentState::Pending,
    );
    (plan.segments[0].hash.clone(), plan.segments[1].hash.clone())
}

#[test]
fn scenario_preview_cache_invalidates_and_preserves_clip_source_fps() {
    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "混在fpsキャッシュ整合".to_string(),
            CanvasSpec {
                width: WIDTH,
                height: HEIGHT,
                fps: 24,
                background_hex: "#10141e".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = snap.document.id.clone();

    let mut tl = app.get_timeline(&pid).expect("get timeline");
    tl.fps = 24;
    tl.fps_num = Some(RationalFps::FPS_23_976.num);
    tl.fps_den = Some(RationalFps::FPS_23_976.den);
    tl.tracks.push(TimelineTrack {
        id: "v2".to_string(),
        name: "映像 2".to_string(),
        kind: TrackKind::Video,
        clips: Vec::new(),
        subtitle_cues: Vec::new(),
        visible: true,
        muted: false,
        solo: false,
        volume_db: 0.0,
        gain_db: 0.0,
        pan: 0.0,
        default_subtitle_style: None,
        default_fit_mode: None,
    });
    app.timeline_flows()
        .restore_timeline(tl)
        .expect("restore timeline");

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("c1", "本編60fps", "/virtual/main_60.mp4", 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add c1");
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("c2", "別区間クリップ", "/virtual/other.mp4", 2_000, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add c2");
    app.add_timeline_clip(
        &pid,
        "v2",
        make_clip("m1", "型抜き元", "/virtual/matte_30.mp4", 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add m1");
    app.set_clip_track_matte(
        &pid,
        "c1",
        Some(ClipTrackMatteSpec {
            enabled: true,
            matte_clip_id: "m1".to_string(),
            mode: TrackMatteMode::Alpha,
            hide_matte_source: true,
            feather_px: 0.0,
        }),
        "gui",
    )
    .expect("set track matte");

    // 1. 元の撮影フレームレート設定・変更・解除で対象区間のキャッシュ識別値が変化し、無関係区間は維持されること
    let (h_none, other_base) = segment_hashes(&app, &pid);

    let fps_60 = RationalFps::from_integer(60);
    let fps_2997 = RationalFps::FPS_29_97;
    app.set_clip_source_fps(&pid, "c1", Some(fps_60), "gui")
        .expect("set c1 60fps");
    let (h_60, other_60) = segment_hashes(&app, &pid);

    app.set_clip_source_fps(&pid, "c1", Some(fps_2997), "gui")
        .expect("set c1 29.97fps");
    let (h_2997, other_2997) = segment_hashes(&app, &pid);

    app.set_clip_source_fps(&pid, "c1", None, "gui")
        .expect("clear c1 source fps");
    let (h_reset, other_reset) = segment_hashes(&app, &pid);

    app.set_clip_source_fps(&pid, "m1", Some(fps_60), "gui")
        .expect("set m1 60fps");
    let (h_matte_60, other_matte_60) = segment_hashes(&app, &pid);

    println!("H_NONE={h_none}");
    println!("H_C1_60={h_60}");
    println!("H_C1_2997={h_2997}");
    println!("H_C1_RESET={h_reset}");
    println!("H_M1_60={h_matte_60}");
    println!(
        "OTHER_SEG_UNCHANGED={}",
        other_base == other_60
            && other_60 == other_2997
            && other_2997 == other_reset
            && other_reset == other_matte_60
    );

    assert_ne!(h_60, h_none, "c1 source_fps=60 で識別値が変わること");
    assert_ne!(h_2997, h_60, "c1 source_fps=29.97 で識別値が変わること");
    assert_ne!(h_2997, h_none, "c1 source_fps=29.97 が None と異なること");
    assert_eq!(h_reset, h_none, "c1 source_fps 解除で元の識別値に戻ること");
    assert_ne!(
        h_matte_60, h_none,
        "型抜き元 m1 source_fps=60 で識別値が変わること"
    );
    assert_eq!(other_60, other_base, "別区間キャッシュは影響を受けないこと");
    assert_eq!(
        other_2997, other_base,
        "別区間キャッシュは影響を受けないこと"
    );
    assert_eq!(
        other_reset, other_base,
        "別区間キャッシュは影響を受けないこと"
    );
    assert_eq!(
        other_matte_60, other_base,
        "別区間キャッシュは影響を受けないこと"
    );

    // 2. 区間切り出し後の情報保持と本番書き出し計画との一致
    app.set_clip_source_fps(&pid, "c1", Some(fps_60), "gui")
        .expect("set c1 60fps");
    app.set_clip_source_fps(&pid, "m1", Some(fps_2997), "gui")
        .expect("set m1 29.97fps");
    let full_seq = app.get_timeline(&pid).expect("get full seq");
    let sliced = slice_sequence_for_preview_segment(&full_seq, 0, 2_000);
    println!(
        "SLICED_FPS c1={:?} m1={:?}",
        sliced.sequence.clip_source_fps("c1"),
        sliced.sequence.clip_source_fps("m1")
    );
    assert_eq!(sliced.sequence.clip_source_fps("c1"), Some(fps_60));
    assert_eq!(sliced.sequence.clip_source_fps("m1"), Some(fps_2997));

    let export_spec = VideoExportSpec {
        output_path: "/virtual/out.mp4".to_string(),
        width: WIDTH,
        height: HEIGHT,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let full_plan = TimelineRenderPlan::from_sequence(&full_seq, &export_spec).expect("full plan");
    let seg_plan = TimelineRenderPlan::from_sequence_for_preview_segment(
        &sliced.sequence,
        &export_spec,
        sliced.local_range_start_ms,
        sliced.local_range_end_ms,
        Some("#10141e"),
    )
    .expect("seg plan");
    let full_c1_fps = full_plan
        .video_layers
        .iter()
        .find(|l| l.clip_id == "c1")
        .and_then(|l| l.source_fps);
    let seg_c1_fps = seg_plan
        .video_layers
        .iter()
        .find(|l| l.clip_id == "c1")
        .and_then(|l| l.source_fps);
    println!("PLAN_C1_FPS full={full_c1_fps:?} seg={seg_c1_fps:?}");
    assert_eq!(seg_c1_fps, full_c1_fps);
    assert_eq!(seg_c1_fps, Some(fps_60));
}
