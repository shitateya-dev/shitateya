//! 利用者シナリオ検証（Issue #723）:
//! 端数付きフレームレート（`24000/1001`）の長尺作品で複合クリップを
//! まとめ（`create_compound_clip`）→ 展開評価（`expanded_for_evaluation`）→
//! 再展開（`ungroup_compound_clip`）した際、10 分時点（14,386 コマ）や
//! 1 時間時点（86,314 コマ）で整数 24fps 換算による +14〜+86 コマの位置ずれが
//! 起きないこと、実確認フレームが一致すること、および親子合計の大きな回転角が
//! `±3600°` 内にクランプされ `validate()` を通過することを検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    compose_clip_transform, ClipColorAdjustment, ClipPlacementMode, ClipTransform,
    CompoundClipSelectionRef, CreateCompoundClipSpec, RationalFps, TimelineClip,
};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue723_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create scratch dir");
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_scene_card(path: &Path, w: u32, h: u32) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba([220, 48, 62, 255]));
    for y in 0..h {
        for x in 0..w {
            let border = x < 8 || x >= w - 8 || y < 8 || y >= h - 8;
            let bar = (x > 90 && x < 230) && (y > 60 && y < 120);
            if border || bar {
                img.put_pixel(x, y, Rgba([250, 204, 21, 255]));
            }
        }
    }
    img.save(path).expect("save scene card");
}

fn compute_psnr_rgb(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut mse = 0.0_f64;
    let total = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            let d = f64::from(pa[c]) - f64::from(pb[c]);
            mse += d * d;
        }
    }
    mse /= total.max(1) as f64;
    if mse <= 1e-12 {
        99.9
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    }
}

fn make_frame_clip(
    id: &str,
    src: String,
    start_frame: u64,
    duration_frames: u64,
    rate: RationalFps,
) -> TimelineClip {
    let mut clip = TimelineClip {
        id: id.to_string(),
        name: format!("Shot {id}"),
        source_path: src,
        start_ms: 0,
        duration_ms: 1_000,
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
        muted: true,
        fit_mode: None,
        start_frame: Some(start_frame),
        duration_frames: Some(duration_frames),
        source_in_frame: Some(0),
    };
    clip.sync_ms_from_frames_rational(rate);
    clip
}

#[test]
fn scenario_1_rational_23976_compound_group_expand_ungroup_and_rotation_clamp() {
    let rate = RationalFps::FPS_23_976;

    // 1. Rotation clamp in compose_clip_transform keeps output valid within [-3600, 3600].
    let pos_parent = ClipTransform {
        rotation_deg: 2_000.0,
        ..ClipTransform::default()
    };
    let pos_child = ClipTransform {
        rotation_deg: 2_000.0,
        ..ClipTransform::default()
    };
    let composed_pos = compose_clip_transform(&pos_child, &pos_parent);
    assert_eq!(composed_pos.rotation_deg, 3_600.0);
    composed_pos
        .validate()
        .expect("clamped positive rotation valid");

    let neg_parent = ClipTransform {
        rotation_deg: -2_000.0,
        ..ClipTransform::default()
    };
    let neg_child = ClipTransform {
        rotation_deg: -2_000.0,
        ..ClipTransform::default()
    };
    let composed_neg = compose_clip_transform(&neg_child, &neg_parent);
    assert_eq!(composed_neg.rotation_deg, -3_600.0);
    composed_neg
        .validate()
        .expect("clamped negative rotation valid");

    // 2. 10-minute (14,386f) and 1-hour (86,314f) round-trip at 24000/1001 fps.
    let dir = ScratchDir::new("rational_roundtrip");
    let card_path = dir.path("card.png");
    write_scene_card(&card_path, 320, 180);

    for (label, start_frame) in [("10min", 14_386u64), ("1hour", 86_314u64)] {
        let app = ShitateyaApp::with_in_memory_presets();
        let created = app
            .create_project(
                format!("Issue 723 {label}"),
                CanvasSpec {
                    width: 320,
                    height: 180,
                    fps: 24,
                    background_hex: "#181e2a".to_string(),
                },
                "test",
            )
            .expect("create project");
        let pid = created.document.id.clone();

        // Set project timeline to 24000/1001 rational fps.
        let mut seq = app.get_timeline(&pid).expect("get timeline");
        seq.fps = 24;
        seq.fps_num = Some(24_000);
        seq.fps_den = Some(1_001);
        app.timeline_flows()
            .restore_timeline(seq)
            .expect("set rational fps");

        let orig_clip = make_frame_clip(
            "shot_a",
            card_path.to_string_lossy().into_owned(),
            start_frame,
            24,
            rate,
        );
        let expected_start_ms = orig_clip.start_ms;
        let expected_start_frame = orig_clip.start_frame.unwrap();

        app.add_timeline_clip(&pid, "v1", orig_clip, ClipPlacementMode::Exact, "test")
            .expect("add clip");

        let mut seq = app.get_timeline(&pid).expect("get timeline");
        let def = seq
            .create_compound_clip(CreateCompoundClipSpec {
                name: Some(format!("Group {label}")),
                compound_id: None,
                selections: vec![CompoundClipSelectionRef {
                    track_id: "v1".to_string(),
                    clip_id: "shot_a".to_string(),
                }],
            })
            .expect("create compound");
        let proxy_id = def.id;

        // Verify expanded_for_evaluation preserves exact rational frame & ms.
        let expanded = seq.expanded_for_evaluation();
        let flat_clip = &expanded
            .tracks
            .iter()
            .find(|t| t.id == "v1")
            .expect("v1")
            .clips[0];
        let flat_sf = flat_clip.start_frame.expect("flat start_frame");
        eprintln!(
            "[Issue #723 {label}] EXPECTED_SF={expected_start_frame} EXPECTED_MS={expected_start_ms} FLAT_SF={flat_sf} FLAT_MS={}",
            flat_clip.start_ms
        );
        assert_eq!(
            flat_sf, expected_start_frame,
            "{label}: flat start_frame drift"
        );
        assert_eq!(
            flat_clip.start_ms, expected_start_ms,
            "{label}: flat start_ms drift"
        );

        // Verify decompose_compound_clip preserves exact rational frame & ms.
        seq.decompose_compound_clip("v1", &proxy_id)
            .expect("decompose compound");
        let restored = &seq.tracks.iter().find(|t| t.id == "v1").expect("v1").clips[0];
        let restored_sf = restored.start_frame.expect("restored start_frame");
        eprintln!(
            "[Issue #723 {label}] RESTORED_SF={restored_sf} RESTORED_MS={} DRIFT_FRAMES={} DRIFT_MS={}",
            restored.start_ms,
            restored_sf as i64 - expected_start_frame as i64,
            restored.start_ms as i64 - expected_start_ms as i64,
        );
        assert_eq!(
            restored_sf, expected_start_frame,
            "{label}: restored start_frame drifted"
        );
        assert_eq!(
            restored.start_ms, expected_start_ms,
            "{label}: restored start_ms drifted"
        );
    }
}

#[test]
fn scenario_2_preview_frame_at_10min_matches_before_and_after_compound_ungroup() {
    let rate = RationalFps::FPS_23_976;
    let dir = ScratchDir::new("preview_10min");
    let card_path = dir.path("card.png");
    write_scene_card(&card_path, 320, 180);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue 723 Preview".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#181e2a".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    let mut seq = app.get_timeline(&pid).expect("get timeline");
    seq.fps = 24;
    seq.fps_num = Some(24_000);
    seq.fps_den = Some(1_001);
    app.timeline_flows()
        .restore_timeline(seq)
        .expect("set rational fps");

    let start_frame = 14_386u64;
    let orig_clip = make_frame_clip(
        "shot_10m",
        card_path.to_string_lossy().into_owned(),
        start_frame,
        24,
        rate,
    );
    let check_ms = orig_clip.start_ms;
    app.add_timeline_clip(&pid, "v1", orig_clip, ClipPlacementMode::Exact, "test")
        .expect("add clip");

    let ref_png = image::load_from_memory_with_format(
        &app.render_timeline_frame(&pid, check_ms, None)
            .expect("render ref")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode ref")
    .to_rgba8();

    let mut seq = app.get_timeline(&pid).expect("get timeline");
    let def = seq
        .create_compound_clip(CreateCompoundClipSpec {
            name: Some("Group 10m".to_string()),
            compound_id: None,
            selections: vec![CompoundClipSelectionRef {
                track_id: "v1".to_string(),
                clip_id: "shot_10m".to_string(),
            }],
        })
        .expect("group");
    seq.decompose_compound_clip("v1", &def.id)
        .expect("decompose");
    app.timeline_flows()
        .restore_timeline(seq)
        .expect("restore decomposed timeline");

    let after_png = image::load_from_memory_with_format(
        &app.render_timeline_frame(&pid, check_ms, None)
            .expect("render after")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode after")
    .to_rgba8();

    if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_COMPOUND_723_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = ref_png.save(out_dir.join("ref_600016ms.png"));
        let _ = after_png.save(out_dir.join("after_ungroup_600016ms.png"));
    }

    let center_px = after_png.get_pixel(160, 90).0;
    let psnr = compute_psnr_rgb(&ref_png, &after_png);
    eprintln!("[Issue #723 PREVIEW] CHECK_MS={check_ms} CENTER={center_px:?} PSNR={psnr:.2}dB");
    assert!(
        psnr >= 40.0,
        "preview at 10min (frame {start_frame}, {check_ms}ms) must match after ungroup (got PSNR={psnr:.2}dB, center={center_px:?})"
    );
}
