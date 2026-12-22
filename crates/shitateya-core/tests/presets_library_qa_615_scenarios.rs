//! 利用者シナリオ: 演出プリセットと共有素材ライブラリーの境界・耐障害・衝突防止（Issue #615）
//!
//! docs/system/scenarios/presets-library-qa-615.md の S1〜S5 を通常入口から検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Barrier};
use std::thread;

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::asset_library::domain::{
    validate_entry_id, AssetCreationRecipe, AssetLibraryError, AssetLibraryQuery,
    SaveAssetToLibraryRequest,
};
use shitateya_core::features::presets::adapters::{
    render_scene_overlays_png, InMemoryPresetStore, JsonFilePresetStore, JsonFileScenePresetStore,
};
use shitateya_core::features::presets::application::flows::{
    PresetLibraryFlows, PresetSearchQuery, ScenePresetFlows,
};
use shitateya_core::features::presets::domain::{
    builtin_presets, builtin_scene_composition_presets, CreativePreset, CubicBezierCurve,
    FilmStripEdge, PresetCategory, PresetError, SceneCompositionPreset, SceneOverlaySpec,
    SceneSlotSpec,
};
use shitateya_core::features::project::domain::CanvasSpec;

static SCRATCH_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCRATCH_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_presets_lib_615_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.0.join(rel)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_test_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create png parent dir");
    }
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save_with_format(path, ImageFormat::Png)
        .expect("write png");
}

fn decode_png(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode overlay png")
        .to_rgba8()
}

fn make_minimal_custom_preset(id: &str, name: &str) -> CreativePreset {
    CreativePreset {
        id: id.to_string(),
        name: name.to_string(),
        category: PresetCategory::Effect,
        is_builtin: false,
        tags: vec!["自作".to_string(), "highlight".to_string()],
        description: "テスト用独自プリセット".to_string(),
        duration_ms: Some(400),
        curve: CubicBezierCurve::EASE_IN_OUT,
        parameters: Default::default(),
        keyframes: Vec::new(),
        effects: Vec::new(),
        color_grade: None,
        crop_mask: None,
        subtitle_style: None,
        source_preset_ids: Vec::new(),
    }
}

fn make_minimal_scene_slot(
    slot_key: &str,
    start_offset_ms: u32,
    duration_ms: Option<u32>,
) -> SceneSlotSpec {
    SceneSlotSpec {
        slot_key: slot_key.to_string(),
        label: "スロット".to_string(),
        accepted_kinds: vec!["any".to_string()],
        z_order: 0,
        start_offset_ms,
        duration_ms,
        fit_mode: Some("cover".to_string()),
        crop: None,
        blend_mode: None,
        pos_x: 0.0,
        pos_y: 0.0,
        scale: 1.0,
        rotation: 0.0,
        opacity: 1.0,
        keyframes: Vec::new(),
        color_grade: None,
        effects: Vec::new(),
        transition_in: None,
        transition_duration_ms: None,
    }
}

fn make_minimal_scene_preset(
    id: &str,
    name: &str,
    default_duration_ms: u32,
    slots: Vec<SceneSlotSpec>,
) -> SceneCompositionPreset {
    SceneCompositionPreset {
        id: id.to_string(),
        name: name.to_string(),
        description: "テスト用独自シーン構成".to_string(),
        is_builtin: false,
        tags: vec!["自作シーン".to_string(), "cinema".to_string()],
        default_duration_ms,
        slots,
        overlays: Vec::new(),
        scene_color_grade: None,
        subtitle_default: None,
    }
}

#[test]
fn s1_film_strip_and_odd_letterbox_overlay_render_safely() {
    let hole_rgb = [242, 239, 233];
    let film = |edge: FilmStripEdge, bar_ratio: f64, hole_count: u16, border_px: u16| {
        vec![SceneOverlaySpec::FilmStripFrame {
            edge,
            bar_ratio,
            frame_color_hex: "#0d0d0f".to_string(),
            hole_color_hex: "#f2efe9".to_string(),
            hole_count,
            border_px,
        }]
    };

    // Zero dimensions must remain rejected
    assert!(matches!(
        render_scene_overlays_png(0, 100, &film(FilmStripEdge::TopBottom, 0.12, 10, 2)),
        Err(PresetError::InvalidSpec(_))
    ));
    assert!(matches!(
        render_scene_overlays_png(100, 0, &film(FilmStripEdge::TopBottom, 0.12, 10, 2)),
        Err(PresetError::InvalidSpec(_))
    ));

    // Extreme small dimensions, high hole counts, bar_ratio extremes, max border_px
    let edge_cases = [
        ("tb_small_h", 64, 8, FilmStripEdge::TopBottom, 0.25, 6, 2),
        ("lr_small_w", 8, 64, FilmStripEdge::LeftRight, 0.25, 6, 2),
        (
            "tb_many_holes",
            192,
            108,
            FilmStripEdge::TopBottom,
            0.12,
            64,
            2,
        ),
        (
            "lr_many_holes",
            108,
            192,
            FilmStripEdge::LeftRight,
            0.12,
            64,
            2,
        ),
        ("tiny_2x2_tb", 2, 2, FilmStripEdge::TopBottom, 0.45, 64, 64),
        ("tiny_2x2_lr", 2, 2, FilmStripEdge::LeftRight, 0.45, 64, 64),
        (
            "min_bar_max_border_tb",
            64,
            32,
            FilmStripEdge::TopBottom,
            0.02,
            10,
            64,
        ),
        (
            "min_bar_max_border_lr",
            32,
            64,
            FilmStripEdge::LeftRight,
            0.02,
            10,
            64,
        ),
    ];

    for (label, w, h, edge, bar_ratio, hole_count, border_px) in edge_cases {
        let bytes = render_scene_overlays_png(w, h, &film(edge, bar_ratio, hole_count, border_px))
            .unwrap_or_else(|err| panic!("{label} should render without error: {err}"));
        let img = decode_png(&bytes);
        assert_eq!(img.dimensions(), (w, h), "{label} dimensions mismatch");

        // Border pixel on edge band must be opaque
        assert!(
            img.get_pixel(0, 0)[3] > 0,
            "{label} top-left border must be drawn"
        );
        match edge {
            FilmStripEdge::TopBottom => {
                assert!(
                    img.get_pixel(w / 2, h - 1)[3] > 0,
                    "{label} bottom band must be drawn"
                );
            }
            FilmStripEdge::LeftRight => {
                assert!(
                    img.get_pixel(w - 1, h / 2)[3] > 0,
                    "{label} right band must be drawn"
                );
            }
        }

        // For 192x108 / 108x192 with 64 holes (pitch = 3.0 < 3.75), holes are safely omitted
        // while center remains fully transparent.
        if label == "tb_many_holes" || label == "lr_many_holes" {
            assert_eq!(
                img.get_pixel(w / 2, h / 2)[3],
                0,
                "{label} center must remain transparent"
            );
            let hole_pixels = img
                .pixels()
                .filter(|px| px[3] > 0 && [px[0], px[1], px[2]] == hole_rgb)
                .count();
            assert_eq!(
                hole_pixels, 0,
                "{label} omitted holes must not leak hole_color pixels"
            );
        }
    }

    // Normal 320x180 regression: both bands, sprocket holes, and transparent center present
    for edge in [FilmStripEdge::TopBottom, FilmStripEdge::LeftRight] {
        let bytes = render_scene_overlays_png(320, 180, &film(edge, 0.12, 10, 2))
            .expect("normal film strip renders");
        let img = decode_png(&bytes);
        assert_eq!(img.dimensions(), (320, 180));
        assert_eq!(img.get_pixel(160, 90)[3], 0, "center must be transparent");
        let hole_pixels = img
            .pixels()
            .filter(|px| px[3] > 0 && [px[0], px[1], px[2]] == hole_rgb)
            .count();
        assert!(
            hole_pixels > 100,
            "normal film strip ({edge:?}) must draw sprocket holes"
        );
    }

    // Odd canvas size (321x181) CinemaLetterbox symmetry & transparent center
    let lb_wide = decode_png(
        &render_scene_overlays_png(
            321,
            181,
            &[SceneOverlaySpec::CinemaLetterbox {
                aspect_ratio: 2.35,
                color_hex: "#000000".to_string(),
                opacity: 1.0,
            }],
        )
        .expect("odd 2.35:1 letterbox"),
    );
    let top_h = (0..181u32)
        .take_while(|&y| lb_wide.get_pixel(160, y)[3] == 255)
        .count();
    let bot_h = (0..181u32)
        .rev()
        .take_while(|&y| lb_wide.get_pixel(160, y)[3] == 255)
        .count();
    assert!(top_h > 0 && top_h == bot_h, "top={top_h} bot={bot_h}");
    assert_eq!(lb_wide.get_pixel(160, 90)[3], 0);

    for aspect in [1.0, 9.0 / 16.0] {
        let lb_pillar = decode_png(
            &render_scene_overlays_png(
                321,
                181,
                &[SceneOverlaySpec::CinemaLetterbox {
                    aspect_ratio: aspect,
                    color_hex: "#000000".to_string(),
                    opacity: 1.0,
                }],
            )
            .expect("odd pillarbox"),
        );
        let left_w = (0..321u32)
            .take_while(|&x| lb_pillar.get_pixel(x, 90)[3] == 255)
            .count();
        let right_w = (0..321u32)
            .rev()
            .take_while(|&x| lb_pillar.get_pixel(x, 90)[3] == 255)
            .count();
        assert!(
            left_w > 0 && left_w == right_w,
            "left={left_w} right={right_w}"
        );
        assert_eq!(lb_pillar.get_pixel(160, 90)[3], 0);
    }
}

#[test]
fn s2_preset_id_validation_and_corrupt_file_resilience() {
    let scratch = ScratchDir::new("presets_resilience");
    let preset_dir = scratch.path("presets");
    let scene_dir = scratch.path("scenes");
    let preset_store = JsonFilePresetStore::new(&preset_dir);
    let scene_store = JsonFileScenePresetStore::new(&scene_dir);
    let preset_flows = PresetLibraryFlows::new(&preset_store);
    let scene_flows = ScenePresetFlows::new(&scene_store);

    // Leading/trailing dot and traversal IDs must be rejected everywhere
    for bad_id in [".", ".hidden_preset", "trailing_dot.", "../escape"] {
        assert!(
            matches!(
                preset_flows.save_custom_preset(make_minimal_custom_preset(bad_id, "不正")),
                Err(PresetError::InvalidSpec(_))
            ),
            "preset save must reject '{bad_id}'"
        );
        assert!(
            matches!(
                scene_flows.save_custom_preset(make_minimal_scene_preset(
                    bad_id,
                    "不正シーン",
                    2000,
                    vec![make_minimal_scene_slot("s1", 0, None)],
                )),
                Err(PresetError::InvalidSpec(_))
            ),
            "scene save must reject '{bad_id}'"
        );
    }

    // No hidden dotfiles written on disk
    if preset_dir.exists() {
        for entry in fs::read_dir(&preset_dir).expect("read preset dir") {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            assert!(!name.starts_with('.'), "unexpected hidden file: {name}");
        }
    }

    // Whitespace-padded IDs: rejected by PresetLibraryFlows & in-memory/file stores;
    // trimmed as existing contract in ScenePresetFlows::save_custom_preset
    assert!(matches!(
        preset_flows.save_custom_preset(make_minimal_custom_preset("  padded_id  ", "空白ID")),
        Err(PresetError::InvalidSpec(_))
    ));
    let mem_store = InMemoryPresetStore::default();
    assert!(matches!(
        PresetLibraryFlows::new(&mem_store)
            .save_custom_preset(make_minimal_custom_preset("  padded_id  ", "空白ID")),
        Err(PresetError::InvalidSpec(_))
    ));
    let trimmed_scene = scene_flows
        .save_custom_preset(make_minimal_scene_preset(
            "  padded_id  ",
            "空白トリム確認",
            2000,
            vec![make_minimal_scene_slot("s1", 0, None)],
        ))
        .expect("ScenePresetFlows trims padded id");
    assert_eq!(trimmed_scene.id, "padded_id");
    scene_flows
        .delete_preset("padded_id")
        .expect("cleanup trimmed scene");

    // Middle single dot remains valid
    let dotted = preset_flows
        .save_custom_preset(make_minimal_custom_preset("my_preset.v1", "ドット付き"))
        .expect("middle dot preset saves");
    assert_eq!(dotted.id, "my_preset.v1");
    preset_flows
        .delete_preset("my_preset.v1")
        .expect("delete middle dot preset");

    // Save valid custom preset & scene preset, then inject corrupt/invalid/temp files
    preset_flows
        .save_custom_preset(make_minimal_custom_preset(
            "custom_valid_a",
            "自作ハイライト強調",
        ))
        .expect("save custom_valid_a");
    scene_flows
        .save_custom_preset(make_minimal_scene_preset(
            "scene_valid_a",
            "自作シネマ3分割",
            2000,
            vec![make_minimal_scene_slot("s1", 0, None)],
        ))
        .expect("save scene_valid_a");

    fs::write(preset_dir.join("broken_trunc.preset.json"), "{ \"id\": ")
        .expect("write truncated preset");
    fs::write(
        preset_dir.join("broken_invalid.preset.json"),
        serde_json::to_string(&CreativePreset {
            duration_ms: Some(0),
            ..make_minimal_custom_preset("broken_invalid", "不正期間")
        })
        .unwrap(),
    )
    .expect("write invalid preset");
    fs::write(
        preset_dir.join(".stale.preset.json.shitateya-tmp-1-1"),
        "{ stale",
    )
    .expect("write stale tmp preset");

    fs::write(scene_dir.join("broken_trunc.json"), "{ \"id\": ").expect("write truncated scene");
    fs::write(
        scene_dir.join("broken_invalid.json"),
        serde_json::to_string(&make_minimal_scene_preset(
            "broken_invalid",
            "不正期間シーン",
            0,
            vec![make_minimal_scene_slot("s1", 0, None)],
        ))
        .unwrap(),
    )
    .expect("write invalid scene");
    fs::write(scene_dir.join(".stale.json.shitateya-tmp-1-1"), "{ stale")
        .expect("write stale tmp scene");

    // List, search, and Japanese name resolution must keep working cleanly
    let all_presets = preset_flows.list_all().expect("list_all survives corrupt");
    assert_eq!(all_presets.len(), builtin_presets().len() + 1);
    assert!(all_presets.iter().any(|p| p.id == "custom_valid_a"));
    assert!(!all_presets
        .iter()
        .any(|p| p.id.contains("broken") || p.id.contains("stale")));

    let custom_only = preset_flows
        .search(&PresetSearchQuery {
            custom_only: true,
            ..Default::default()
        })
        .expect("custom search survives corrupt");
    assert_eq!(custom_only.len(), 1);
    assert_eq!(custom_only[0].id, "custom_valid_a");

    assert_eq!(
        preset_flows
            .resolve_preset("明るく華やか暗所救済")
            .expect("resolve builtin by JP name")
            .id,
        "builtin_look_bright_vivid_rescue"
    );
    assert_eq!(
        preset_flows
            .resolve_preset("自作ハイライト強調")
            .expect("resolve custom by JP name")
            .id,
        "custom_valid_a"
    );
    assert!(preset_flows.get_preset("broken_trunc").is_err());
    assert!(preset_flows.get_preset("broken_invalid").is_err());
    assert!(matches!(
        preset_flows.delete_preset("builtin_transition_cross_dissolve"),
        Err(PresetError::BuiltinProtected(_))
    ));

    let all_scenes = scene_flows
        .list_all()
        .expect("scene list_all survives corrupt");
    assert_eq!(
        all_scenes.len(),
        builtin_scene_composition_presets().len() + 1
    );
    assert!(all_scenes.iter().any(|p| p.id == "scene_valid_a"));
    assert!(!all_scenes
        .iter()
        .any(|p| p.id.contains("broken") || p.id.contains("stale")));
    assert_eq!(
        scene_flows
            .resolve_preset("縦3段・左右時間差フェードイン")
            .expect("resolve builtin scene by JP name")
            .id,
        "builtin_scene_staggered_3row_gallery"
    );
    assert_eq!(
        scene_flows
            .resolve_preset("自作シネマ3分割")
            .expect("resolve custom scene by JP name")
            .id,
        "scene_valid_a"
    );
    assert!(scene_flows.get_preset("broken_trunc").is_err());
    assert!(scene_flows.get_preset("broken_invalid").is_err());
    assert!(matches!(
        scene_flows.delete_preset("builtin_scene_staggered_3row_gallery"),
        Err(PresetError::BuiltinProtected(_))
    ));
}

#[test]
fn s3_scene_slot_unreachable_start_offset_rejected_and_timing_bounded() {
    let scratch = ScratchDir::new("scene_timing");
    let scene_store = JsonFileScenePresetStore::new(scratch.path("scenes"));
    let scene_flows = ScenePresetFlows::new(&scene_store);

    for (label, offset, dur) in [
        ("case_a_at_end_with_dur", 2_000, Some(500)),
        ("case_b_past_end_with_dur", 3_000, Some(500)),
        ("case_c_at_end_without_dur", 2_000, None),
    ] {
        let preset = make_minimal_scene_preset(
            "bad_timing_scene",
            "不正タイミング",
            2_000,
            vec![make_minimal_scene_slot("slot_1", offset, dur)],
        );
        assert!(
            matches!(preset.validate(), Err(PresetError::InvalidSpec(_))),
            "{label} validate must fail"
        );
        assert!(
            matches!(
                scene_flows.save_custom_preset(preset),
                Err(PresetError::InvalidSpec(_))
            ),
            "{label} save_custom_preset must fail"
        );
    }

    // Case D: exact fit
    let slot_d = make_minimal_scene_slot("slot_d", 1_500, Some(500));
    let preset_d = make_minimal_scene_preset("good_d", "正常D", 2_000, vec![slot_d.clone()]);
    preset_d.validate().expect("case D valid");
    assert_eq!(slot_d.resolve_timing(2_000, 2_000, false), (1_500, 500));

    // Case E: starts inside default duration, explicit duration extends slightly past end (compat)
    let slot_e = make_minimal_scene_slot("slot_e", 1_500, Some(800));
    let preset_e = make_minimal_scene_preset("good_e", "正常E", 2_000, vec![slot_e.clone()]);
    preset_e.validate().expect("case E valid");
    assert_eq!(slot_e.resolve_timing(2_000, 2_000, false), (1_500, 500));

    // Built-in 4 presets under normal, compressed (1000ms), and extreme (1ms) durations
    for preset in builtin_scene_composition_presets() {
        preset.validate().expect("builtin scene preset valid");
        for scene_ms in [1_000u32, 1u32] {
            let _auto_scale = preset.needs_proportional_time_scaling(scene_ms);
            for scale_timing in [true, false] {
                for slot in &preset.slots {
                    let (start, dur) =
                        slot.resolve_timing(preset.default_duration_ms, scene_ms, scale_timing);
                    assert!(
                        start < scene_ms,
                        "{} scene_ms={scene_ms} scale={scale_timing}: start={start}",
                        preset.id
                    );
                    assert!(dur >= 1);
                    assert!(
                        start.saturating_add(dur) <= scene_ms,
                        "{} scene_ms={scene_ms} scale={scale_timing}: end={}",
                        preset.id,
                        start.saturating_add(dur)
                    );
                }
            }
        }
    }
}

#[test]
fn s4_cubic_bezier_small_t_precision_monotonicity_and_bounds() {
    let sample_y_analytic = |y1: f64, y2: f64, u: f64| -> f64 {
        let cy = 3.0 * y1;
        let by = 3.0 * (y2 - y1) - cy;
        let ay = 1.0 - cy - by;
        ((ay * u + by) * u + cy) * u
    };

    // Flat start: x(u) = u^3
    for (y1, y2) in [(4.0, 4.0), (1.0, 1.0)] {
        let curve = CubicBezierCurve::new(0.0, y1, 0.0, y2);
        curve.validate().expect("flat-start curve valid");
        for t in [1e-12, 5e-11, 9e-11, 1.1e-10, 1e-6, 1e-3, 0.5, 0.999_999] {
            let actual = curve.evaluate(t);
            let expected = sample_y_analytic(y1, y2, t.cbrt());
            assert!(
                (actual - expected).abs() < 1e-6,
                "flat-start (0,{y1},0,{y2}) t={t}: actual={actual:.6e} expected={expected:.6e}"
            );
        }
    }

    // Flat end: x(u) = 1 - (1 - u)^3
    let flat_end = CubicBezierCurve::new(1.0, 0.0, 1.0, 0.0);
    flat_end.validate().expect("flat-end curve valid");
    for delta in [1.1e-10_f64, 9e-11, 5e-11, 1e-12] {
        let t = 1.0 - delta;
        let u = 1.0 - delta.cbrt();
        let actual = flat_end.evaluate(t);
        let expected = sample_y_analytic(0.0, 0.0, u);
        assert!(
            (actual - expected).abs() < 1e-6,
            "flat-end t={t}: actual={actual:.6e} expected={expected:.6e}"
        );
    }

    // Monotonicity across [0, 1] curves
    let mut ts = vec![0.0, 1e-12, 5e-11, 9e-11, 1.1e-10, 1e-6];
    for i in 1..100 {
        ts.push(i as f64 / 100.0);
    }
    ts.extend_from_slice(&[
        1.0 - 1e-6,
        1.0 - 1.1e-10,
        1.0 - 9e-11,
        1.0 - 5e-11,
        1.0 - 1e-12,
        1.0,
    ]);
    for curve in [
        CubicBezierCurve::new(0.0, 1.0, 0.0, 1.0),
        CubicBezierCurve::new(1.0, 0.0, 1.0, 0.0),
        CubicBezierCurve::EASE_IN,
        CubicBezierCurve::EASE_OUT,
        CubicBezierCurve::EASE_IN_OUT,
        CubicBezierCurve::WHIP_SNAP,
        CubicBezierCurve::new(1.0, 0.0, 0.0, 1.0),
    ] {
        let mut prev = -1.0_f64;
        for &t in &ts {
            let y = curve.evaluate(t);
            assert!(y.is_finite());
            assert!(
                y + 1e-12 >= prev,
                "monotonicity violated on {curve:?} at t={t}: prev={prev} y={y}"
            );
            prev = y;
        }
    }

    // Extreme anticipation/overshoot curves stay finite and hit extremes
    let overshoot = CubicBezierCurve::OVERSHOOT_POP;
    assert!(overshoot.evaluate(0.65) > 1.0);
    for extreme in [
        CubicBezierCurve::new(0.5, -4.0, 0.5, 4.0),
        CubicBezierCurve::new(1.0, -4.0, 0.0, 4.0),
    ] {
        extreme.validate().expect("extreme valid");
        let pts = extreme.sample_points(100);
        assert!(pts.iter().all(|(_, y)| y.is_finite()));
        assert!(pts.iter().any(|(_, y)| *y < 0.0));
        assert!(pts.iter().any(|(_, y)| *y > 1.0));
    }

    // Boundaries & non-finite t
    for curve in [
        CubicBezierCurve::LINEAR,
        CubicBezierCurve::OVERSHOOT_POP,
        CubicBezierCurve::new(0.0, -4.0, 1.0, 4.0),
    ] {
        assert_eq!(curve.evaluate(0.0), 0.0);
        assert_eq!(curve.evaluate(1.0), 1.0);
        assert_eq!(curve.evaluate(-0.5), 0.0);
        assert_eq!(curve.evaluate(1.5), 1.0);
        assert_eq!(curve.evaluate(f64::NAN), 0.0);
        assert_eq!(curve.evaluate(f64::INFINITY), 0.0);
        assert_eq!(curve.evaluate(f64::NEG_INFINITY), 0.0);
    }

    // Valid & invalid control points
    CubicBezierCurve::new(0.0, -4.0, 1.0, 4.0)
        .validate()
        .expect("valid boundary");
    CubicBezierCurve::new(0.0, 4.0, 1.0, -4.0)
        .validate()
        .expect("valid boundary");
    for bad in [
        CubicBezierCurve::new(-0.01, 0.0, 0.5, 1.0),
        CubicBezierCurve::new(0.5, 0.0, 1.01, 1.0),
        CubicBezierCurve::new(0.5, -4.01, 0.5, 1.0),
        CubicBezierCurve::new(0.5, 0.0, 0.5, 4.01),
        CubicBezierCurve::new(f64::NAN, 0.0, 0.5, 1.0),
        CubicBezierCurve::new(0.5, f64::INFINITY, 0.5, 1.0),
    ] {
        assert!(matches!(bad.validate(), Err(PresetError::InvalidSpec(_))));
    }
}

#[test]
fn s5_shared_asset_library_collision_whitespace_mismatch_and_symlink_guards() {
    let scratch = ScratchDir::new("asset_library_qa");
    let lib_root = scratch.path("library");

    // 1. Parallel saves across independent ShitateyaApp instances (Japanese-only + long ASCII prefix)
    let specs = vec![
        ("red_jp.png", "赤背景スタジオ", [220, 40, 40, 255]),
        ("blue_jp.png", "青背景スタジオ", [40, 90, 220, 255]),
        (
            "hero_v1.png",
            "product_hero_shot_final_v1",
            [40, 200, 110, 255],
        ),
        (
            "hero_v2.png",
            "product_hero_shot_final_v2",
            [230, 180, 40, 255],
        ),
    ];
    let mut prepared = Vec::new();
    for (file, title, rgba) in specs {
        let path = scratch.path(&format!("src/{file}"));
        write_test_png(&path, 32, 32, rgba);
        prepared.push((path, title.to_string()));
    }

    let barrier = Arc::new(Barrier::new(prepared.len()));
    let mut handles = Vec::new();
    for (path, title) in prepared {
        let lib = lib_root.clone();
        let b = Arc::clone(&barrier);
        handles.push(thread::spawn(move || {
            let app = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib);
            b.wait();
            app.save_asset_to_library(SaveAssetToLibraryRequest {
                source_path: path.to_string_lossy().into_owned(),
                title,
                kind: None,
                recipe: AssetCreationRecipe::default(),
                source_project: None,
            })
            .expect("parallel save to shared asset library")
        }));
    }

    let mut saved_entries = Vec::new();
    for h in handles {
        saved_entries.push(h.join().expect("thread join"));
    }

    let mut ids = std::collections::BTreeSet::new();
    let mut seq_suffixes = std::collections::BTreeSet::new();
    for entry in &saved_entries {
        assert!(entry.id.len() <= 80, "entry id too long: {}", entry.id);
        assert!(ids.insert(entry.id.clone()), "duplicate id: {}", entry.id);
        let tail = entry
            .id
            .rsplit('_')
            .next()
            .expect("entry id must have unique sequence suffix");
        seq_suffixes.insert(tail.to_string());
    }
    assert_eq!(
        seq_suffixes.len(),
        saved_entries.len(),
        "independent ShitateyaApp instances must produce distinct non-timestamp suffixes: {:?}",
        saved_entries.iter().map(|e| &e.id).collect::<Vec<_>>()
    );

    let app = ShitateyaApp::with_in_memory_presets().with_asset_library_dir(&lib_root);
    let listed = app
        .search_asset_library(&AssetLibraryQuery::default())
        .expect("list all saved assets");
    assert_eq!(listed.len(), 4, "all 4 parallel assets must survive");
    assert_eq!(
        app.search_asset_library(&AssetLibraryQuery {
            text: Some("赤背景".to_string()),
            ..Default::default()
        })
        .expect("search JP title")
        .len(),
        1
    );

    // 2. Whitespace-padded entry IDs must be rejected
    assert!(matches!(
        validate_entry_id("  lib_demo_1  "),
        Err(AssetLibraryError::InvalidSpec(_))
    ));
    assert!(app.get_asset_library_entry("  lib_demo_1  ").is_err());
    assert!(app.delete_asset_library_entry("  lib_demo_1  ").is_err());
    let entries_dir = lib_root.join("entries");
    for ent in fs::read_dir(&entries_dir).expect("read entries dir") {
        let name = ent.unwrap().file_name().to_string_lossy().into_owned();
        assert_eq!(name.trim(), name, "whitespace entry dir created: '{name}'");
    }

    // 3. Mismatched directory name vs metadata.json entry.id must be excluded from list AND get
    let entry_a = &saved_entries[0];
    let src_dir = entries_dir.join(&entry_a.id);
    let wrong_dir = entries_dir.join("wrong_dir_name");
    fs::create_dir_all(wrong_dir.join("asset")).expect("create wrong_dir_name");
    fs::copy(
        src_dir.join("metadata.json"),
        wrong_dir.join("metadata.json"),
    )
    .expect("copy mismatched metadata");
    let after_mismatch = app
        .search_asset_library(&AssetLibraryQuery::default())
        .expect("list after mismatched dir");
    assert_eq!(after_mismatch.len(), 4, "mismatched dir must be skipped");
    assert!(
        app.get_asset_library_entry("wrong_dir_name").is_err(),
        "get(wrong_dir_name) must not return mismatched entry"
    );

    // 4. Symlink escape guards (Unix): main asset, thumbnail, companion, and entry dir itself
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        let secret = scratch.path("outside_secret.txt");
        fs::write(&secret, b"TOP_SECRET_DATA").expect("write outside secret");

        // 4a. Main asset symlink escape
        let main_escape = saved_entries[1].clone();
        let main_path = entries_dir
            .join(&main_escape.id)
            .join(&main_escape.stored_rel_path);
        fs::remove_file(&main_path).expect("remove original main");
        symlink(&secret, &main_path).expect("symlink main to outside");
        assert!(
            app.resolve_asset_library_asset_path(&main_escape).is_err(),
            "main asset symlink outside entry dir must be rejected"
        );

        let proj_snap = app
            .create_project(
                "Symlink Guard Project".to_string(),
                CanvasSpec {
                    width: 320,
                    height: 180,
                    fps: 30,
                    background_hex: "#000000".to_string(),
                },
                "test",
            )
            .expect("create project");
        let proj_file = scratch.path("proj_symlink/test.sht");
        app.save_project_to_path(&proj_snap.document.id, &proj_file.to_string_lossy())
            .expect("save project");
        assert!(
            app.import_library_asset_to_project(&proj_snap.document.id, &main_escape.id, "test")
                .is_err(),
            "import_into_project must block escaping main asset symlink"
        );

        // 4b. Thumbnail symlink escape
        let thumb_escape = saved_entries[2].clone();
        let thumb_path = entries_dir.join(&thumb_escape.id).join("thumbnail.png");
        fs::remove_file(&thumb_path).expect("remove original thumb");
        symlink(&secret, &thumb_path).expect("symlink thumb to outside");
        let resolved_thumb = app.resolve_asset_library_thumbnail_path(&thumb_escape);
        assert!(
            matches!(resolved_thumb, Ok(None) | Err(_)),
            "escaping thumbnail path must not be returned: {resolved_thumb:?}"
        );
        let read_thumb = app.read_asset_library_thumbnail(&thumb_escape.id);
        assert!(
            matches!(read_thumb, Ok(None) | Err(_)),
            "escaping thumbnail bytes must not be returned: {read_thumb:?}"
        );

        // 4c. Companion symlink escape
        let obj_dir = scratch.path("obj_comp_src");
        fs::create_dir_all(&obj_dir).expect("create obj_comp_src");
        let mtl_src = obj_dir.join("part.mtl");
        fs::write(&mtl_src, "newmtl M\nKd 1 1 1\n").expect("write mtl");
        let obj_src = obj_dir.join("part.obj");
        fs::write(
            &obj_src,
            "mtllib part.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
        )
        .expect("write obj");
        let comp_entry = app
            .save_asset_to_library(SaveAssetToLibraryRequest {
                source_path: obj_src.to_string_lossy().into_owned(),
                title: "コンパニオン検査OBJ".to_string(),
                kind: None,
                recipe: AssetCreationRecipe::default(),
                source_project: None,
            })
            .expect("save obj entry");
        let comp_mtl_path = entries_dir.join(&comp_entry.id).join("asset/part.mtl");
        fs::remove_file(&comp_mtl_path).expect("remove stored mtl");
        symlink(&secret, &comp_mtl_path).expect("symlink companion mtl to outside");
        assert!(
            app.import_library_asset_to_project(&proj_snap.document.id, &comp_entry.id, "test")
                .is_err(),
            "import_into_project must block escaping companion symlink"
        );
        let leaked_comp = scratch
            .path("proj_symlink/library_imports")
            .join(&comp_entry.id)
            .join("part.mtl");
        assert!(
            !leaked_comp.exists(),
            "escaping companion must not be copied into project dir"
        );

        // 4d. Entry directory itself symlinked outside entries_dir
        let outside_entry_dir = scratch.path("outside_entry_dir");
        fs::create_dir_all(outside_entry_dir.join("asset")).expect("create outside entry");
        let forged_meta = fs::read_to_string(src_dir.join("metadata.json"))
            .expect("read meta")
            .replace(&entry_a.id, "symlink_dir_escape");
        fs::write(outside_entry_dir.join("metadata.json"), forged_meta)
            .expect("write forged metadata");
        fs::write(outside_entry_dir.join("asset/red_jp.png"), b"OUTSIDE")
            .expect("write forged asset");
        symlink(&outside_entry_dir, entries_dir.join("symlink_dir_escape"))
            .expect("symlink entry dir outside");
        assert!(
            app.get_asset_library_entry("symlink_dir_escape").is_err(),
            "symlinked entry dir outside library must be rejected"
        );
        assert!(
            !app.search_asset_library(&AssetLibraryQuery::default())
                .expect("list ignores symlinked entry dir")
                .iter()
                .any(|e| e.id == "symlink_dir_escape"),
            "list must ignore symlinked entry dir"
        );
    }
}
