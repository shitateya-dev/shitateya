//! 利用者シナリオ検証（Issue #705）:
//! 拡大縮小（Zoom）・移動（PanX/PanY）・回転（Rotation）・透明度（Opacity）・
//! ぼかし（BlurRadius）などのキーフレーム変化を付けた映像・画像クリップを途中で分割した際、
//! 分割境界で前半の静止や後半の急変・固定値への巻き戻り・制御点欠落が発生せず、
//! `.sht` 保存→再読込後の確認画像（Preview PNG）および実 FFmpeg 書き出し動画（MP4）が
//! 分割前と高い一致度で連続することを検証する。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, EasingKind,
    ExportQuality, KeyframeProperty, KeyframeSpec, TimelineClip, VideoEncodingSettings,
    VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue705_{label}_{}_{seq}",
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

fn write_backdrop_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        let t = y as f32 / (height.saturating_sub(1).max(1) as f32);
        let r = (24.0 + t * 18.0).round() as u8;
        let g = (30.0 + t * 20.0).round() as u8;
        let b = (42.0 + t * 24.0).round() as u8;
        for x in 0..width {
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img.save(path).expect("save backdrop");
}

/// Asymmetric colorful emblem card so Zoom / Pan / Rotation / Opacity / Blur jumps are unmistakable.
fn write_hero_card_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::from_pixel(width, height, Rgba([0, 0, 0, 0]));
    let x0 = width / 4;
    let x1 = width * 3 / 4;
    let y0 = height / 4;
    let y1 = height * 3 / 4;
    for y in y0..y1 {
        for x in x0..x1 {
            let border = x < x0 + 6 || x >= x1 - 6 || y < y0 + 6 || y >= y1 - 6;
            let color = if border {
                Rgba([248, 250, 252, 255])
            } else if x < width / 2 && y < height / 2 {
                Rgba([59, 130, 246, 255]) // bright blue top-left
            } else if x >= width / 2 && y < height / 2 {
                Rgba([239, 68, 68, 255]) // crimson top-right
            } else if x < width / 2 {
                Rgba([16, 185, 129, 255]) // emerald bottom-left
            } else {
                Rgba([245, 158, 11, 255]) // amber bottom-right
            };
            img.put_pixel(x, y, color);
        }
    }
    // High-contrast top-right notch dot to make rotation unmistakable.
    let cx = (x1 - 24) as i32;
    let cy = (y0 + 20) as i32;
    for y in (cy - 10).max(0)..(cy + 10).min(height as i32) {
        for x in (cx - 10).max(0)..(cx + 10).min(width as i32) {
            if (x - cx) * (x - cx) + (y - cy) * (y - cy) <= 81 {
                img.put_pixel(x as u32, y as u32, Rgba([255, 255, 255, 255]));
            }
        }
    }
    img.save(path).expect("save hero card");
}

fn extract_mp4_frame_at_sec(mp4_path: &Path, sec: f64) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("resolve ffmpeg");
    let out_png = mp4_path.with_extension(format!("frame_{}.png", (sec * 1000.0).round() as u32));
    let status = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            mp4_path.to_str().expect("mp4 path utf8"),
            "-frames:v",
            "1",
            out_png.to_str().expect("png path utf8"),
        ])
        .status()
        .expect("spawn ffmpeg");
    assert!(status.success(), "ffmpeg frame extraction failed");
    image::open(&out_png)
        .expect("decode extracted mp4 frame")
        .to_rgba8()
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

fn kf(
    id: &str,
    property: KeyframeProperty,
    time_ms: u32,
    value: f64,
    easing: EasingKind,
) -> KeyframeSpec {
    KeyframeSpec {
        id: id.to_string(),
        property,
        time_ms,
        value,
        easing,
    }
}

fn assert_unique_kf_ids(clip: &TimelineClip, label: &str) {
    let mut seen = HashSet::new();
    for k in &clip.keyframes {
        assert!(
            seen.insert(k.id.clone()),
            "{label}: duplicate keyframe id '{}'",
            k.id
        );
    }
}

fn assert_close(actual: f64, expected: f64, eps: f64, label: &str) {
    assert!(
        (actual - expected).abs() <= eps,
        "{label}: expected {expected:.4}, got {actual:.4}"
    );
}

fn make_hero_clip(source_path: String, keyframes: Vec<KeyframeSpec>) -> TimelineClip {
    TimelineClip {
        id: "hero".to_string(),
        name: "Hero Card".to_string(),
        source_path,
        start_ms: 0,
        duration_ms: 2_000,
        source_in_ms: 0,
        // Intentionally distinct from keyframe endpoints to detect fallback snaps.
        transform: ClipTransform {
            pan_x: -0.45,
            pan_y: 0.25,
            zoom: 0.55,
            rotation_deg: -30.0,
            opacity: 0.2,
            ..ClipTransform::default()
        },
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes,
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: true,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn make_multi_prop_keyframes() -> Vec<KeyframeSpec> {
    vec![
        kf("z0", KeyframeProperty::Zoom, 0, 0.85, EasingKind::Linear),
        kf(
            "z1",
            KeyframeProperty::Zoom,
            2_000,
            1.95,
            EasingKind::Linear,
        ),
        kf("px0", KeyframeProperty::PanX, 0, -0.32, EasingKind::Linear),
        kf(
            "px1",
            KeyframeProperty::PanX,
            2_000,
            0.32,
            EasingKind::Linear,
        ),
        kf("r0", KeyframeProperty::Rotation, 0, 0.0, EasingKind::Linear),
        kf(
            "r1",
            KeyframeProperty::Rotation,
            2_000,
            90.0,
            EasingKind::Linear,
        ),
        kf("o0", KeyframeProperty::Opacity, 0, 1.0, EasingKind::Linear),
        kf(
            "o1",
            KeyframeProperty::Opacity,
            2_000,
            0.35,
            EasingKind::Linear,
        ),
        kf(
            "b0",
            KeyframeProperty::BlurRadius,
            0,
            0.0,
            EasingKind::Linear,
        ),
        kf(
            "b1",
            KeyframeProperty::BlurRadius,
            2_000,
            8.0,
            EasingKind::Linear,
        ),
    ]
}

fn setup_app_with_hero(dir: &ScratchDir, keyframes: Vec<KeyframeSpec>) -> (ShitateyaApp, String) {
    let bg_path = dir.path("backdrop.png");
    let hero_path = dir.path("hero.png");
    write_backdrop_png(&bg_path, 320, 180);
    write_hero_card_png(&hero_path, 320, 180);

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue 705 Clip Split".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#181e2a".to_string(),
            },
            "test",
        )
        .expect("create project");
    let project_id = created.document.id.clone();

    app.add_timeline_clip(
        &project_id,
        "v1",
        TimelineClip {
            id: "bg".to_string(),
            name: "Backdrop".to_string(),
            source_path: bg_path.to_string_lossy().into_owned(),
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
            muted: true,
            fit_mode: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add bg");

    app.add_timeline_clip(
        &project_id,
        "v2",
        make_hero_clip(hero_path.to_string_lossy().into_owned(), keyframes),
        ClipPlacementMode::Overlay,
        "test",
    )
    .expect("add hero");

    (app, project_id)
}

#[test]
fn scenario_1_split_preserves_interpolation_easing_hold_exact_and_per_property_clamps() {
    let dir = ScratchDir::new("logic");

    // 1. Multi-property linear midpoint split.
    let (app, pid) = setup_app_with_hero(&dir, make_multi_prop_keyframes());
    let orig_clip = app
        .get_timeline(&pid)
        .unwrap()
        .tracks
        .iter()
        .find(|t| t.id == "v2")
        .unwrap()
        .clips[0]
        .clone();
    let (seq, right_id) = app
        .timeline_flows()
        .split_clip(&pid, "v2", "hero", 1_000, Some("hero_r".to_string()))
        .expect("split");
    assert_eq!(right_id, "hero_r");
    let v2 = &seq.tracks.iter().find(|t| t.id == "v2").unwrap().clips;
    let left = &v2[0];
    let right = &v2[1];
    left.validate().expect("left valid");
    right.validate().expect("right valid");
    assert_unique_kf_ids(left, "linear left");
    assert_unique_kf_ids(right, "linear right");

    let expected = [
        (KeyframeProperty::Zoom, 1.40, "zoom"),
        (KeyframeProperty::PanX, 0.0, "pan_x"),
        (KeyframeProperty::Rotation, 45.0, "rotation"),
        (KeyframeProperty::Opacity, 0.675, "opacity"),
        (KeyframeProperty::BlurRadius, 4.0, "blur"),
    ];
    for (prop, exp, name) in expected {
        assert_close(
            left.evaluate_property(prop, 1_000).expect(name),
            exp,
            1e-6,
            &format!("left_end.{name}"),
        );
        assert_close(
            right.evaluate_property(prop, 0).expect(name),
            exp,
            1e-6,
            &format!("right_start.{name}"),
        );
        for t in (0..=2_000).step_by(200) {
            let orig_v = orig_clip.evaluate_property(prop, t).unwrap();
            let split_v = if t <= 1_000 {
                left.evaluate_property(prop, t).unwrap()
            } else {
                right.evaluate_property(prop, t - 1_000).unwrap()
            };
            assert_close(split_v, orig_v, 1e-6, &format!("{name}@t={t}"));
        }
    }

    // 2. EaseInOut midpoint split preserves boundary value (no jump cliff).
    let (app_e, pid_e) = setup_app_with_hero(
        &dir,
        vec![
            kf("e0", KeyframeProperty::Zoom, 0, 1.0, EasingKind::Linear),
            kf(
                "e1",
                KeyframeProperty::Zoom,
                2_000,
                2.0,
                EasingKind::EaseInOut,
            ),
        ],
    );
    let orig_e = app_e
        .get_timeline(&pid_e)
        .unwrap()
        .tracks
        .iter()
        .find(|t| t.id == "v2")
        .unwrap()
        .clips[0]
        .clone();
    let (seq_e, _) = app_e
        .timeline_flows()
        .split_clip(&pid_e, "v2", "hero", 700, Some("hero_r".to_string()))
        .expect("split eased");
    let v2e = &seq_e.tracks.iter().find(|t| t.id == "v2").unwrap().clips;
    let exp_e = orig_e
        .evaluate_property(KeyframeProperty::Zoom, 700)
        .unwrap();
    assert_close(
        v2e[0]
            .evaluate_property(KeyframeProperty::Zoom, 700)
            .unwrap(),
        exp_e,
        1e-6,
        "eased.left_end",
    );
    assert_close(
        v2e[1].evaluate_property(KeyframeProperty::Zoom, 0).unwrap(),
        exp_e,
        1e-6,
        "eased.right_start",
    );
    v2e[0].validate().unwrap();
    v2e[1].validate().unwrap();

    // 3. Hold outgoing semantics (k0=Hold -> holds k0.value across split; k0=Linear, k1=Hold -> linear stays linear).
    let (app_h, pid_h) = setup_app_with_hero(
        &dir,
        vec![
            kf("h0", KeyframeProperty::Zoom, 0, 1.0, EasingKind::Hold),
            kf("h1", KeyframeProperty::Zoom, 2_000, 2.0, EasingKind::Linear),
            kf("lh0", KeyframeProperty::PanX, 0, -0.2, EasingKind::Linear),
            kf("lh1", KeyframeProperty::PanX, 2_000, 0.2, EasingKind::Hold),
        ],
    );
    let (seq_h, _) = app_h
        .timeline_flows()
        .split_clip(&pid_h, "v2", "hero", 1_000, Some("hero_r".to_string()))
        .expect("split hold");
    let v2h = &seq_h.tracks.iter().find(|t| t.id == "v2").unwrap().clips;
    assert_close(
        v2h[0]
            .evaluate_property(KeyframeProperty::Zoom, 900)
            .unwrap(),
        1.0,
        1e-6,
        "hold.left",
    );
    assert_close(
        v2h[1]
            .evaluate_property(KeyframeProperty::Zoom, 500)
            .unwrap(),
        1.0,
        1e-6,
        "hold.right_mid",
    );
    assert_close(
        v2h[1]
            .evaluate_property(KeyframeProperty::Zoom, 1_000)
            .unwrap(),
        2.0,
        1e-6,
        "hold.right_end",
    );
    // AE-style: k1=Hold does NOT leak backward into preceding Linear segment.
    assert_close(
        v2h[0]
            .evaluate_property(KeyframeProperty::PanX, 1_000)
            .unwrap(),
        0.0,
        1e-6,
        "trailing_hold.left_end",
    );
    assert_close(
        v2h[1].evaluate_property(KeyframeProperty::PanX, 0).unwrap(),
        0.0,
        1e-6,
        "trailing_hold.right_start",
    );
    v2h[0].validate().unwrap();
    v2h[1].validate().unwrap();

    // 4. Exact-timestamp keyframe split preserves boundary keyframe on BOTH halves (never dropped on right).
    let (app_x, pid_x) = setup_app_with_hero(
        &dir,
        vec![
            kf("x0", KeyframeProperty::Zoom, 0, 1.0, EasingKind::Hold),
            kf("x1", KeyframeProperty::Zoom, 1_000, 1.8, EasingKind::Linear),
        ],
    );
    let (seq_x, _) = app_x
        .timeline_flows()
        .split_clip(&pid_x, "v2", "hero", 1_000, Some("hero_r".to_string()))
        .expect("split exact");
    let v2x = &seq_x.tracks.iter().find(|t| t.id == "v2").unwrap().clips;
    assert_close(
        v2x[0]
            .evaluate_property(KeyframeProperty::Zoom, 900)
            .unwrap(),
        1.0,
        1e-6,
        "exact.left_before",
    );
    assert_close(
        v2x[1].evaluate_property(KeyframeProperty::Zoom, 0).unwrap(),
        1.8,
        1e-6,
        "exact.right_at_cut",
    );
    assert_unique_kf_ids(&v2x[0], "exact left");
    assert_unique_kf_ids(&v2x[1], "exact right");

    // 5. Independent per-property clamps when splitting before first / after last keyframe.
    let (app_c1, pid_c1) = setup_app_with_hero(
        &dir,
        vec![
            kf("cz0", KeyframeProperty::Zoom, 0, 1.0, EasingKind::Linear),
            kf(
                "cz1",
                KeyframeProperty::Zoom,
                2_000,
                2.0,
                EasingKind::Linear,
            ),
            kf(
                "co0",
                KeyframeProperty::Opacity,
                600,
                0.9,
                EasingKind::Linear,
            ),
            kf(
                "co1",
                KeyframeProperty::Opacity,
                1_400,
                0.4,
                EasingKind::Linear,
            ),
            kf(
                "cb0",
                KeyframeProperty::BlurRadius,
                0,
                2.0,
                EasingKind::Linear,
            ),
            kf(
                "cb1",
                KeyframeProperty::BlurRadius,
                800,
                10.0,
                EasingKind::Linear,
            ),
        ],
    );
    let (seq_c1, _) = app_c1
        .timeline_flows()
        .split_clip(&pid_c1, "v2", "hero", 300, Some("hero_r".to_string()))
        .expect("split before first");
    let v2c1 = &seq_c1.tracks.iter().find(|t| t.id == "v2").unwrap().clips;
    assert_close(
        v2c1[0]
            .evaluate_property(KeyframeProperty::Opacity, 150)
            .expect("before-first opacity must clamp"),
        0.9,
        1e-6,
        "before_first.opacity",
    );
    v2c1[0].validate().unwrap();
    v2c1[1].validate().unwrap();

    let (app_c2, pid_c2) = setup_app_with_hero(
        &dir,
        vec![
            kf("cz0", KeyframeProperty::Zoom, 0, 1.0, EasingKind::Linear),
            kf(
                "cz1",
                KeyframeProperty::Zoom,
                2_000,
                2.0,
                EasingKind::Linear,
            ),
            kf(
                "co0",
                KeyframeProperty::Opacity,
                600,
                0.9,
                EasingKind::Linear,
            ),
            kf(
                "co1",
                KeyframeProperty::Opacity,
                1_400,
                0.4,
                EasingKind::Linear,
            ),
            kf(
                "cb0",
                KeyframeProperty::BlurRadius,
                0,
                2.0,
                EasingKind::Linear,
            ),
            kf(
                "cb1",
                KeyframeProperty::BlurRadius,
                800,
                10.0,
                EasingKind::Linear,
            ),
        ],
    );
    let (seq_c2, _) = app_c2
        .timeline_flows()
        .split_clip(&pid_c2, "v2", "hero", 1_700, Some("hero_r".to_string()))
        .expect("split after last");
    let v2c2 = &seq_c2.tracks.iter().find(|t| t.id == "v2").unwrap().clips;
    assert_close(
        v2c2[1]
            .evaluate_property(KeyframeProperty::Opacity, 100)
            .expect("after-last opacity must clamp"),
        0.4,
        1e-6,
        "after_last.opacity",
    );
    assert_close(
        v2c2[1]
            .evaluate_property(KeyframeProperty::BlurRadius, 100)
            .expect("after-last blur must clamp"),
        10.0,
        1e-6,
        "after_last.blur",
    );
    v2c2[0].validate().unwrap();
    v2c2[1].validate().unwrap();

    // 6. Consecutive / repeated splits keep unique keyframe IDs and continuous values.
    let (app_m, pid_m) = setup_app_with_hero(&dir, make_multi_prop_keyframes());
    let (_, r1) = app_m
        .timeline_flows()
        .split_clip(&pid_m, "v2", "hero", 1_000, None)
        .expect("split 1");
    let (_, r2) = app_m
        .timeline_flows()
        .split_clip(&pid_m, "v2", &r1, 1_500, None)
        .expect("split right half");
    let (seq_m, _) = app_m
        .timeline_flows()
        .split_clip(&pid_m, "v2", "hero", 500, None)
        .expect("split left half");
    let v2m = &seq_m.tracks.iter().find(|t| t.id == "v2").unwrap().clips;
    assert_eq!(v2m.len(), 4);
    assert!(r2 != r1);
    for (idx, clip) in v2m.iter().enumerate() {
        clip.validate().expect("consecutive split clip valid");
        assert_unique_kf_ids(clip, &format!("consecutive[{idx}]"));
    }
    // Check continuity across all three cut boundaries (500ms, 1000ms, 1500ms).
    for i in 0..3 {
        let a_end = v2m[i]
            .evaluate_property(KeyframeProperty::Zoom, v2m[i].duration_ms)
            .expect("left end zoom");
        let b_start = v2m[i + 1]
            .evaluate_property(KeyframeProperty::Zoom, 0)
            .expect("right start zoom");
        assert_close(b_start, a_end, 1e-6, &format!("cut[{i}].zoom"));
    }
}

#[test]
fn scenario_2_sht_roundtrip_preview_and_mp4_export_continuity_across_split() {
    let dir = ScratchDir::new("render");
    let (app, pid) = setup_app_with_hero(&dir, make_multi_prop_keyframes());

    let ref_pre = image::load_from_memory_with_format(
        &app.render_timeline_frame(&pid, 958, None)
            .expect("ref pre")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode ref pre")
    .to_rgba8();
    let ref_post = image::load_from_memory_with_format(
        &app.render_timeline_frame(&pid, 1_000, None)
            .expect("ref post")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode ref post")
    .to_rgba8();

    app.timeline_flows()
        .split_clip(&pid, "v2", "hero", 1_000, Some("hero_r".to_string()))
        .expect("split hero clip");

    let sht_path = dir.path("issue705_split.sht");
    app.save_project_to_path(&pid, sht_path.to_str().expect("utf8"))
        .expect("save .sht");

    let reloaded = ShitateyaApp::with_in_memory_presets();
    let loaded = reloaded
        .open_project_from_path(sht_path.to_str().expect("utf8"), "test")
        .expect("reopen .sht");
    let rpid = loaded.document.id.clone();

    let split_pre = image::load_from_memory_with_format(
        &reloaded
            .render_timeline_frame(&rpid, 958, None)
            .expect("split pre")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode split pre")
    .to_rgba8();
    let split_post = image::load_from_memory_with_format(
        &reloaded
            .render_timeline_frame(&rpid, 1_000, None)
            .expect("split post")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode split post")
    .to_rgba8();

    let mp4_path = dir.path("issue705_split.mp4");
    let export_spec = VideoExportSpec {
        output_path: mp4_path.to_string_lossy().into_owned(),
        width: 320,
        height: 180,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    };
    let encoding = VideoEncodingSettings {
        quality: ExportQuality::Master,
        ..VideoEncodingSettings::default()
    };
    reloaded
        .export_video_with_encoding(&rpid, &export_spec, &encoding)
        .expect("export split mp4");
    let mp4_pre = extract_mp4_frame_at_sec(&mp4_path, 0.958);
    let mp4_post = extract_mp4_frame_at_sec(&mp4_path, 1.000);

    if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_CLIP_SPLIT_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = ref_pre.save(out_dir.join("ref_pre_958ms.png"));
        let _ = ref_post.save(out_dir.join("ref_post_1000ms.png"));
        let _ = split_pre.save(out_dir.join("split_pre_958ms.png"));
        let _ = split_post.save(out_dir.join("split_post_1000ms.png"));
        let _ = mp4_pre.save(out_dir.join("mp4_pre_958ms.png"));
        let _ = mp4_post.save(out_dir.join("mp4_post_1000ms.png"));
    }

    let psnr_pre = compute_psnr_rgb(&ref_pre, &split_pre);
    let psnr_post = compute_psnr_rgb(&ref_post, &split_post);
    let psnr_mp4_pre = compute_psnr_rgb(&ref_pre, &mp4_pre);
    let psnr_mp4_post = compute_psnr_rgb(&ref_post, &mp4_post);
    let psnr_cut_ref = compute_psnr_rgb(&ref_pre, &ref_post);
    let psnr_cut_split = compute_psnr_rgb(&split_pre, &split_post);
    eprintln!(
        "[Issue #705] PRE_VS_REF={psnr_pre:.2}dB POST_VS_REF={psnr_post:.2}dB MP4_PRE_VS_REF={psnr_mp4_pre:.2}dB MP4_POST_VS_REF={psnr_mp4_post:.2}dB CUT_REF={psnr_cut_ref:.2}dB CUT_SPLIT={psnr_cut_split:.2}dB"
    );

    assert!(
        psnr_pre >= 40.0,
        "split pre-cut frame must match unsplit reference (got {psnr_pre:.2}dB)"
    );
    assert!(
        psnr_post >= 40.0,
        "split post-cut frame must match unsplit reference (got {psnr_post:.2}dB)"
    );
    assert!(
        psnr_mp4_pre >= 35.0,
        "MP4 pre-cut frame must match unsplit reference (got {psnr_mp4_pre:.2}dB)"
    );
    assert!(
        psnr_mp4_post >= 35.0,
        "MP4 post-cut frame must match unsplit reference (got {psnr_mp4_post:.2}dB)"
    );
}
