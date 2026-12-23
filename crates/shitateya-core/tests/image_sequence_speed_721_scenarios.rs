//! 利用者シナリオ検証（Issue #721）:
//! 透過 PNG 連番画像を小数倍率の再生速度（例: 1.16, 0.58, 0.29, 1.15）で
//! タイムライン確認・書き出しした際、浮動小数点誤差で 1 コマ早くずれないこと、
//! 非整数端数の切り捨て規則が維持されること、および古い `missing_indices` を持つ
//! `GapPolicy::SubstitutePath` データが `validate()` で確実に拒否されることを検証する。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    ClipPlacementMode, EffectKind, EffectSpec, GapPolicy, ImageSequenceClipSpec,
    ResolvedSequenceFrame,
};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue721_{label}_{}_{seq}",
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

fn write_seq_card(path: &Path, w: u32, h: u32, bg: [u8; 4], accent: [u8; 4], left_bar: bool) {
    let mut img = RgbaImage::from_pixel(w, h, Rgba(bg));
    for y in 0..h {
        for x in 0..w {
            let border = x < 8 || x >= w - 8 || y < 8 || y >= h - 8;
            let bar = if left_bar {
                (38..80).contains(&x) && (36..(h - 36)).contains(&y)
            } else {
                ((w - 80)..(w - 38)).contains(&x) && (36..(h - 36)).contains(&y)
            };
            let cross = !left_bar && (76..104).contains(&y) && (42..(w - 42)).contains(&x);
            if border || bar || cross {
                img.put_pixel(x, y, Rgba(accent));
            }
        }
    }
    img.save(path).expect("save sequence png");
}

fn make_seq_spec(count: u64) -> ImageSequenceClipSpec {
    let mut frames = BTreeMap::new();
    for i in 0..count {
        frames.insert(i, format!("/tmp/seq_{i:04}.png"));
    }
    ImageSequenceClipSpec {
        prefix: "seq_".to_string(),
        pad_width: 4,
        start_number: 0,
        end_number: count - 1,
        frames,
        missing_indices: Vec::new(),
        gap_policy: GapPolicy::LeaveBlank,
        substitute_path: None,
    }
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

#[test]
fn scenario_1_speed_resolution_floor_precision_and_stale_gap_validation() {
    let spec = make_seq_spec(120);

    // Exact decimal multiples that previously underflowed by 1 frame via raw f64::floor().
    let exact_cases = [
        (25, 1.16, "/tmp/seq_0029.png"),
        (100, 0.29, "/tmp/seq_0029.png"),
        (100, 0.58, "/tmp/seq_0058.png"),
        (50, 0.58, "/tmp/seq_0029.png"),
        (100, 1.15, "/tmp/seq_0115.png"),
    ];
    for (offset, speed, expected_path) in exact_cases {
        let got = spec.resolve_at_timeline_frame(offset, Some(0), 0, 24, speed);
        assert_eq!(
            got,
            ResolvedSequenceFrame::ImagePath(expected_path),
            "offset={offset} speed={speed} resolved {got:?}"
        );
    }

    // Genuine fractions must keep flooring without rounding up.
    assert_eq!(
        spec.resolve_at_timeline_frame(1, Some(0), 0, 24, 0.999_999),
        ResolvedSequenceFrame::ImagePath("/tmp/seq_0000.png")
    );
    assert_eq!(
        spec.resolve_at_timeline_frame(100, Some(0), 0, 24, 0.999_999),
        ResolvedSequenceFrame::ImagePath("/tmp/seq_0099.png")
    );
    assert_eq!(
        spec.resolve_at_timeline_frame(3, Some(0), 0, 24, 0.5),
        ResolvedSequenceFrame::ImagePath("/tmp/seq_0001.png")
    );

    // 1.0x and non-finite speeds keep unity offset.
    assert_eq!(
        spec.resolve_at_timeline_frame(12, Some(0), 0, 24, 1.0),
        ResolvedSequenceFrame::ImagePath("/tmp/seq_0012.png")
    );
    assert_eq!(
        spec.resolve_at_timeline_frame(12, Some(0), 0, 24, f64::NAN),
        ResolvedSequenceFrame::ImagePath("/tmp/seq_0012.png")
    );
    assert_eq!(
        spec.resolve_at_timeline_frame(12, Some(0), 0, 24, f64::INFINITY),
        ResolvedSequenceFrame::ImagePath("/tmp/seq_0012.png")
    );

    // Stale empty missing_indices with actual gap and SubstitutePath (no substitute_path) must fail validate().
    let mut stale_gap_frames = BTreeMap::new();
    stale_gap_frames.insert(1, "/tmp/seq_0001.png".to_string());
    stale_gap_frames.insert(3, "/tmp/seq_0003.png".to_string());
    for bad_sub in [None, Some("   \t  ".to_string())] {
        let stale_spec = ImageSequenceClipSpec {
            prefix: "seq_".to_string(),
            pad_width: 4,
            start_number: 1,
            end_number: 3,
            frames: stale_gap_frames.clone(),
            missing_indices: Vec::new(), // deliberately stale
            gap_policy: GapPolicy::SubstitutePath,
            substitute_path: bad_sub.clone(),
        };
        assert!(
            stale_spec.validate().is_err(),
            "SubstitutePath with real gap and substitute_path={bad_sub:?} must fail validate()"
        );
    }
}

#[test]
fn scenario_2_preview_render_at_116x_frame_25_selects_seq_0029() {
    let dir = ScratchDir::new("preview_116x");
    let mut paths = Vec::new();
    let img_0028 = dir.path("seq_0028.png");
    let img_0029 = dir.path("seq_0029.png");
    // Emerald green for 0..=28 vs crimson + amber crossbar for 29.
    write_seq_card(
        &img_0028,
        320,
        180,
        [16, 138, 92, 255],
        [240, 253, 244, 255],
        true,
    );
    write_seq_card(
        &img_0029,
        320,
        180,
        [204, 38, 56, 255],
        [250, 204, 21, 255],
        false,
    );

    for i in 0..30u32 {
        if i == 29 {
            paths.push(img_0029.to_string_lossy().into_owned());
        } else if i == 28 {
            paths.push(img_0028.to_string_lossy().into_owned());
        } else {
            let p = dir.path(&format!("seq_{i:04}.png"));
            fs::copy(&img_0028, &p).expect("copy 0028");
            paths.push(p.to_string_lossy().into_owned());
        }
    }

    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue 721 Image Sequence Speed".to_string(),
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

    app.import_image_sequence_clip_from_paths(
        &pid,
        "v1",
        "seq_clip".to_string(),
        "Test Seq".to_string(),
        &paths,
        GapPolicy::LeaveBlank,
        None,
        0,
        ClipPlacementMode::Exact,
        None,
        "test",
    )
    .expect("import image sequence");

    // Apply 1.16x playback speed via Speed effect.
    app.timeline_flows()
        .add_clip_effect(
            &pid,
            "v1",
            "seq_clip",
            EffectSpec {
                id: "spd_116".to_string(),
                kind: EffectKind::Speed,
                intensity: 1.16,
                enabled: true,
                color_hex: None,
                secondary: None,
            },
        )
        .expect("set speed 1.16x");

    // Timeline frame 25 at 24fps => 1042ms (25 * 1.16 = 29 exact).
    let rendered_f25 = image::load_from_memory_with_format(
        &app.render_timeline_frame(&pid, 1_042, None)
            .expect("render f25")
            .bytes,
        ImageFormat::Png,
    )
    .expect("decode f25")
    .to_rgba8();
    let expected_0029 = image::open(&img_0029).expect("open 0029").to_rgba8();

    if let Ok(dump_dir) = std::env::var("SHITATEYA_DUMP_SEQ_721_DIR") {
        let out_dir = PathBuf::from(dump_dir);
        let _ = fs::create_dir_all(&out_dir);
        let _ = rendered_f25.save(out_dir.join("preview_f25_116x.png"));
        let _ = expected_0029.save(out_dir.join("expected_0029.png"));
    }

    let center_px = rendered_f25.get_pixel(160, 90).0;
    let psnr = compute_psnr_rgb(&expected_0029, &rendered_f25);
    eprintln!("[Issue #721] PREVIEW_F25_CENTER={center_px:?} PSNR_VS_0029={psnr:.2}dB");
    assert!(
        psnr >= 40.0,
        "frame 25 at 1.16x must render seq_0029 (got PSNR={psnr:.2}dB, center={center_px:?})"
    );
}
