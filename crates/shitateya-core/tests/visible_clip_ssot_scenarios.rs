//! 利用者シナリオ: 映像クリップ表示判定の単一正本パリティ検証（Issue #78）。
//!
//! どの時刻にどの映像クリップを映すかの判断が `timeline::domain::visibility` に一本化され、
//! - ドメイン正本 (`resolve_visible_visual_clips_at` / `collect_renderable_visual_clips`)
//! - 確認用静止画 (`build_frame_spec` および `RealTimelineFrameRenderer`)
//! - FFmpeg 書き出し計画 (`build_render_plan` および実際の `filter_complex` の `enable` 式)
//!
//! 以上が全サンプリング時刻・全トラック状態・遷移重複区間で完全一致することを検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::RealTimelineFrameRenderer;
use shitateya_core::features::timeline::application::ports::TimelineFrameRendererPort;
use shitateya_core::features::timeline::domain::{
    collect_renderable_visual_clips, is_subtitle_track_renderable, is_visual_clip_renderable,
    is_visual_track_renderable, resolve_visible_visual_clips_at, AudioMixPreset,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, TimelineClip, TimelineRenderPlan,
    TimelineSequence, TimelineTrack, TrackKind, TransitionKind, TransitionSpec, VideoExportSpec,
};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempScenarioDir {
    root: PathBuf,
}

impl TempScenarioDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_visible_clip_ssot_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempScenarioDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_solid_png(path: &Path, rgb: [u8; 3]) {
    let img = RgbaImage::from_pixel(64, 64, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    img.save(path).expect("save solid png");
}

fn make_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
    muted: bool,
    transition_in: Option<TransitionSpec>,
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
        transition_in,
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

/// FFmpeg の `filter_complex` から実際の `[...][vc{idx}]overlay=...:enable='gte(t,S)*lt(t,E)'` を
/// 抽出し、時刻 `time_ms` に有効な `video_layers` のクリップ ID を奥→手前順で返す。
///
/// これにより、構造体メソッドだけでなく実際の FFmpeg フィルタ式が正本と食い違っても必ず検知できる。
fn extract_ffmpeg_enabled_clip_ids_at(plan: &TimelineRenderPlan, time_ms: u32) -> Vec<String> {
    let mut enabled = Vec::new();
    for statement in plan.filter_complex.split(';') {
        let Some(vc_pos) = statement.find("][vc") else {
            continue;
        };
        let after_vc = &statement[vc_pos + 4..];
        let Some(bracket_end) = after_vc.find("]overlay=") else {
            continue;
        };
        let raw_idx = &after_vc[..bracket_end];
        if raw_idx.is_empty() || !raw_idx.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let layer_idx: usize = raw_idx.parse().expect("parse overlay layer index");

        let enable_marker = "enable='gte(t,";
        let Some(en_pos) = statement.find(enable_marker) else {
            continue;
        };
        let rest = &statement[en_pos + enable_marker.len()..];
        let Some(mid_pos) = rest.find(")*lt(t,") else {
            continue;
        };
        let start_sec: f64 = rest[..mid_pos].parse().expect("parse enable start sec");
        let after_mid = &rest[mid_pos + ")*lt(t,".len()..];
        let Some(end_pos) = after_mid.find(")'") else {
            continue;
        };
        let end_sec: f64 = after_mid[..end_pos].parse().expect("parse enable end sec");

        let start_ms = (start_sec * 1_000.0).round() as u32;
        let end_ms = (end_sec * 1_000.0).round() as u32;
        if time_ms >= start_ms && time_ms < end_ms {
            enabled.push(plan.video_layers[layer_idx].clip_id.clone());
        }
    }
    enabled
}

fn build_rich_multitrack_sequence(dir: &TempScenarioDir) -> TimelineSequence {
    let red_png = dir.path("clip_normal_red.png");
    let blue_png = dir.path("clip_muted_blue.png");
    let green_png = dir.path("clip_overlay_green.png");
    let yellow_png = dir.path("clip_hidden_yellow.png");
    let purple_png = dir.path("clip_muted_track_purple.png");
    let bgm_wav = dir.path("bgm.wav");

    write_solid_png(&red_png, [220, 40, 40]);
    write_solid_png(&blue_png, [40, 80, 230]);
    write_solid_png(&green_png, [40, 200, 90]);
    write_solid_png(&yellow_png, [230, 210, 40]);
    write_solid_png(&purple_png, [170, 50, 210]);
    fs::write(&bgm_wav, b"RIFF0000WAVE").expect("write dummy bgm path");

    let mut seq =
        TimelineSequence::default_studio_layout("proj_visible_ssot".to_string(), 320, 180, 30);

    // 追加の映像トラック: v3 (非表示), v4 (トラック消音) を v2 の直後へ挿入する
    let insert_pos = seq
        .tracks
        .iter()
        .rposition(|t| t.kind == TrackKind::Video)
        .map_or(0, |pos| pos + 1);
    seq.tracks.insert(
        insert_pos,
        TimelineTrack {
            id: "v3".to_string(),
            name: "Video 3 (Hidden)".to_string(),
            kind: TrackKind::Video,
            muted: false,
            solo: false,
            visible: false,
            volume_db: 0.0,
            gain_db: 0.0,
            pan: 0.0,
            clips: Vec::new(),
            subtitle_cues: Vec::new(),
            default_fit_mode: None,
            default_subtitle_style: None,
        },
    );
    seq.tracks.insert(
        insert_pos + 1,
        TimelineTrack {
            id: "v4".to_string(),
            name: "Video 4 (Track Muted)".to_string(),
            kind: TrackKind::Video,
            muted: true,
            solo: false,
            visible: true,
            volume_db: 0.0,
            gain_db: 0.0,
            pan: 0.0,
            clips: Vec::new(),
            subtitle_cues: Vec::new(),
            default_fit_mode: None,
            default_subtitle_style: None,
        },
    );

    // v1: 通常クリップ (0..2000) + 音だけ消音したクロスディゾルブクリップ (2000..4000, dissolve 600ms)
    seq.place_clip(
        "v1",
        make_clip(
            "clip_normal",
            "Normal Video",
            &red_png,
            0,
            2_000,
            false,
            None,
        ),
        ClipPlacementMode::Exact,
    )
    .expect("add clip_normal");
    seq.place_clip(
        "v1",
        make_clip(
            "clip_muted_dissolve",
            "Muted Video with Dissolve",
            &blue_png,
            2_000,
            2_000,
            true, // 音だけ消音 -> 映像は必ず映り続ける (Issue #60)
            Some(TransitionSpec {
                kind: TransitionKind::CrossDissolve,
                duration_ms: 600,
            }),
        ),
        ClipPlacementMode::Exact,
    )
    .expect("add clip_muted_dissolve");

    // v2: 重なりオーバーレイ (1500..3500) -> v1 より手前に合成される
    seq.place_clip(
        "v2",
        make_clip(
            "clip_overlay",
            "Overlay PiP",
            &green_png,
            1_500,
            2_000,
            false,
            None,
        ),
        ClipPlacementMode::Exact,
    )
    .expect("add clip_overlay");

    // v3 (visible = false): 非表示トラック上のクリップ -> どの時刻でも映らない
    seq.place_clip(
        "v3",
        make_clip(
            "clip_hidden_track",
            "Hidden Track Clip",
            &yellow_png,
            0,
            4_000,
            false,
            None,
        ),
        ClipPlacementMode::Exact,
    )
    .expect("add clip_hidden_track");

    // v4 (muted = true): トラック消音された映像トラック上のクリップ -> どの時刻でも映らない
    seq.place_clip(
        "v4",
        make_clip(
            "clip_muted_track",
            "Muted Video Track Clip",
            &purple_png,
            0,
            4_000,
            false,
            None,
        ),
        ClipPlacementMode::Exact,
    )
    .expect("add clip_muted_track");

    // a_bgm (音声トラック): 映像クリップとしては絶対に返らない
    seq.place_clip(
        "a_bgm",
        make_clip("clip_bgm", "BGM Track", &bgm_wav, 0, 4_000, false, None),
        ClipPlacementMode::Exact,
    )
    .expect("add clip_bgm");

    seq
}

fn export_spec() -> VideoExportSpec {
    VideoExportSpec {
        output_path: "/tmp/visible_clip_ssot_test.mp4".to_string(),
        width: 320,
        height: 180,
        fps: 30,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn assert_all_three_paths_match_at(
    seq: &TimelineSequence,
    plan: &TimelineRenderPlan,
    renderer: &RealTimelineFrameRenderer,
    time_ms: u32,
    expected_ids: &[&str],
) {
    let expected: Vec<String> = expected_ids.iter().map(|s| (*s).to_string()).collect();

    // 1. ドメイン正本 (resolve_visible_visual_clips_at)
    let ssot_ids: Vec<String> = resolve_visible_visual_clips_at(seq, time_ms)
        .into_iter()
        .map(|entry| entry.clip.id.clone())
        .collect();

    // 2. 確認用静止画 (build_frame_spec + RealTimelineFrameRenderer)
    let frame_spec = seq.build_frame_spec(time_ms, None, "#000000".to_string());
    let spec_ids: Vec<String> = frame_spec
        .layers
        .iter()
        .map(|layer| layer.clip_id.clone())
        .collect();
    let rendered = renderer
        .render_frame(&frame_spec)
        .expect("render preview frame");

    // 3. FFmpeg 書き出し計画 (visible_video_clip_ids_at + 実際の filter_complex の enable 式)
    let plan_ids: Vec<String> = plan
        .visible_video_clip_ids_at(time_ms)
        .into_iter()
        .map(str::to_string)
        .collect();
    let ffmpeg_ids = extract_ffmpeg_enabled_clip_ids_at(plan, time_ms);

    assert_eq!(
        ssot_ids, expected,
        "t={time_ms}ms: ドメイン正本 (resolve_visible_visual_clips_at) が期待と食い違った"
    );
    assert_eq!(
        spec_ids, expected,
        "t={time_ms}ms: 確認用静止画仕様 (build_frame_spec) が正本と食い違った"
    );
    assert_eq!(
        rendered.active_clip_ids, expected,
        "t={time_ms}ms: 実フレーム描画結果 (RealTimelineFrameRenderer) が正本と食い違った"
    );
    assert_eq!(
        plan_ids, expected,
        "t={time_ms}ms: 書き出し計画 (TimelineRenderPlan::visible_video_clip_ids_at) が正本と食い違った"
    );
    assert_eq!(
        ffmpeg_ids, expected,
        "t={time_ms}ms: FFmpeg filter_complex の overlay enable 式が正本と食い違った"
    );
}

#[test]
fn scenario_all_paths_match_exact_ordered_visible_clips_across_all_timestamps() {
    let dir = TempScenarioDir::new("multitrack_parity");
    let seq = build_rich_multitrack_sequence(&dir);
    let plan = seq
        .build_render_plan(&export_spec())
        .expect("build render plan");
    let renderer = RealTimelineFrameRenderer;

    // 書き出し計画の video_layers 全体も collect_renderable_visual_clips と完全一致する
    let renderable_ids: Vec<(&str, usize)> = collect_renderable_visual_clips(&seq)
        .into_iter()
        .map(|entry| (entry.clip.id.as_str(), entry.video_track_order))
        .collect();
    let plan_layer_ids: Vec<(&str, usize)> = plan
        .video_layers
        .iter()
        .map(|layer| (layer.clip_id.as_str(), layer.track_order))
        .collect();
    assert_eq!(
        renderable_ids,
        vec![
            ("clip_normal", 0),
            ("clip_muted_dissolve", 0),
            ("clip_overlay", 1),
        ]
    );
    assert_eq!(plan_layer_ids, renderable_ids);

    // 開始・通常区間・オーバーレイ重なり・クロスディゾルブ開始/中間/終端・消音クリップ単独・終了境界・範囲外
    let table: &[(u32, &[&str])] = &[
        (0, &["clip_normal"]),
        (1_000, &["clip_normal"]),
        (1_499, &["clip_normal"]),
        (1_500, &["clip_normal", "clip_overlay"]),
        (1_700, &["clip_normal", "clip_overlay"]),
        (1_999, &["clip_normal", "clip_overlay"]),
        // クロスディゾルブ開始 (2000ms)〜直前 (2599ms): v1 で [前, 次]、その手前に v2
        (
            2_000,
            &["clip_normal", "clip_muted_dissolve", "clip_overlay"],
        ),
        (
            2_300,
            &["clip_normal", "clip_muted_dissolve", "clip_overlay"],
        ),
        (
            2_599,
            &["clip_normal", "clip_muted_dissolve", "clip_overlay"],
        ),
        // クロスディゾルブ完了 (2600ms): 前クリップが外れ、消音クリップ + オーバーレイのみ
        (2_600, &["clip_muted_dissolve", "clip_overlay"]),
        (2_800, &["clip_muted_dissolve", "clip_overlay"]),
        (3_499, &["clip_muted_dissolve", "clip_overlay"]),
        // オーバーレイ終了 (3500ms): 消音クリップ単独でも必ず映る (Issue #60)
        (3_500, &["clip_muted_dissolve"]),
        (3_600, &["clip_muted_dissolve"]),
        (3_999, &["clip_muted_dissolve"]),
        // 終端 (4000ms) と範囲外 (4500ms): 半開区間 [start, end) により空
        (4_000, &[]),
        (4_500, &[]),
    ];

    for &(time_ms, expected) in table {
        assert_all_three_paths_match_at(&seq, &plan, &renderer, time_ms, expected);
    }
}

#[test]
fn scenario_track_visibility_toggle_and_non_blending_transition_stay_in_sync() {
    let dir = TempScenarioDir::new("toggle_and_dip");
    let mut seq = build_rich_multitrack_sequence(&dir);
    let renderer = RealTimelineFrameRenderer;

    // 1. v3 を表示に戻し、v2 を非表示へ切り替えると全経路が一斉に同じ結果へ切り替わる
    for track in &mut seq.tracks {
        if track.id == "v3" {
            track.visible = true;
        } else if track.id == "v2" {
            track.visible = false;
        }
    }
    let toggled_plan = seq
        .build_render_plan(&export_spec())
        .expect("build toggled plan");

    assert_all_three_paths_match_at(
        &seq,
        &toggled_plan,
        &renderer,
        1_700,
        &["clip_normal", "clip_hidden_track"],
    );
    assert_all_three_paths_match_at(
        &seq,
        &toggled_plan,
        &renderer,
        2_300,
        &["clip_normal", "clip_muted_dissolve", "clip_hidden_track"],
    );
    assert_all_three_paths_match_at(
        &seq,
        &toggled_plan,
        &renderer,
        2_800,
        &["clip_muted_dissolve", "clip_hidden_track"],
    );

    // 2. DipToBlack は前クリップを末尾延長せず単独フェードになることも全経路で一致する
    if let Some(v1) = seq.tracks.iter_mut().find(|t| t.id == "v1") {
        if let Some(clip) = v1.clips.iter_mut().find(|c| c.id == "clip_muted_dissolve") {
            clip.transition_in = Some(TransitionSpec {
                kind: TransitionKind::DipToBlack,
                duration_ms: 600,
            });
        }
    }
    let dip_plan = seq
        .build_render_plan(&export_spec())
        .expect("build dip plan");

    assert_all_three_paths_match_at(
        &seq,
        &dip_plan,
        &renderer,
        2_300,
        &["clip_muted_dissolve", "clip_hidden_track"],
    );
}

#[test]
fn scenario_domain_predicates_reject_non_visual_tracks_and_invalid_clips() {
    let dir = TempScenarioDir::new("predicates");
    let seq = build_rich_multitrack_sequence(&dir);

    let v1 = seq.tracks.iter().find(|t| t.id == "v1").expect("v1");
    let v3 = seq.tracks.iter().find(|t| t.id == "v3").expect("v3");
    let v4 = seq.tracks.iter().find(|t| t.id == "v4").expect("v4");
    let sub = seq.tracks.iter().find(|t| t.id == "sub_1").expect("sub_1");
    let bgm = seq.tracks.iter().find(|t| t.id == "a_bgm").expect("a_bgm");

    assert!(is_visual_track_renderable(v1));
    assert!(!is_visual_track_renderable(v3));
    assert!(!is_visual_track_renderable(v4));
    assert!(!is_visual_track_renderable(sub));
    assert!(!is_visual_track_renderable(bgm));

    assert!(is_subtitle_track_renderable(sub));
    assert!(!is_subtitle_track_renderable(v1));
    assert!(!is_subtitle_track_renderable(bgm));

    let muted_clip = v1
        .clips
        .iter()
        .find(|c| c.id == "clip_muted_dissolve")
        .expect("muted clip");
    assert!(
        is_visual_clip_renderable(v1, muted_clip),
        "clip.muted は音だけの消音であり、映像の描画対象から外してはならない"
    );

    let mut zero_duration = muted_clip.clone();
    zero_duration.duration_ms = 0;
    assert!(!is_visual_clip_renderable(v1, &zero_duration));

    let mut empty_source = muted_clip.clone();
    empty_source.source_path = "   ".to_string();
    assert!(!is_visual_clip_renderable(v1, &empty_source));
}
