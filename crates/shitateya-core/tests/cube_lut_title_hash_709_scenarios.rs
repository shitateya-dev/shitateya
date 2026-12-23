//! 利用者シナリオ検証（Issue #709）:
//! DaVinci Resolve や Adobe Premiere Pro などから書き出した `.cube` ファイルの
//! 引用符付き `TITLE` 内に `#`・日本語・エスケープ引用符が含まれていても、
//! 名称が途中で切り落とされたり閉じ忘れの引用符が残ったりせず、
//! 引用符なし名称のアポストロフィ誤認も起こさず、`.sht` 保存・再読込・色適用まで一致することを検証する。

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    apply_cube_lut_rgba, parse_cube_lut, resolve_cube_lut, ClipAdvancedColorSpec,
    ClipColorAdjustment, ClipLutSpec, ClipPlacementMode, ClipTransform, CustomLutEntry,
    TimelineClip,
};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_issue709_{label}_{}_{seq}",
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

fn build_cube_with_title(title_line: &str) -> String {
    format!(
        "\
{title_line}
LUT_3D_SIZE 2 # minimal 2x2x2 cube
DOMAIN_MIN 0.0 0.0 0.0 # min bound
DOMAIN_MAX 1.0 1.0 1.0 # max bound
0.05 0.02 0.00 # black -> warm
0.95 0.05 0.02 # red
0.04 0.92 0.06 # green
0.98 0.90 0.08 # yellow
0.02 0.04 0.90 # blue
0.94 0.08 0.88 # magenta
0.05 0.90 0.86 # cyan
1.00 0.96 0.88 # white -> warm
"
    )
}

#[test]
fn scenario_1_quoted_title_hash_utf8_escapes_apostrophes_and_comments() {
    let cases = [
        (r#"TITLE "Kodak 2383 #D65""#, "Kodak 2383 #D65"),
        (r#"TITLE "CM Finish #2" # studio master"#, "CM Finish #2"),
        (r#"TITLE 'Film Print #A' # alt cut"#, "Film Print #A"),
        (
            r#"TITLE "映画風 #1 仕上げ" # 日本語タイトル"#,
            "映画風 #1 仕上げ",
        ),
        (r#"TITLE "Say \"Hi\" #3" # escaped quote"#, r#"Say "Hi" #3"#),
        (r#"TITLE "Path \\" # note"#, r#"Path \"#),
        (r#"TITLE "C:\LUT\film #1" # win path"#, r#"C:\LUT\film #1"#),
        (r#"TITLE Director's Look # note"#, "Director's Look"),
        (r#"TITLE "" # empty"#, "Fallback Name"),
        (r#"TITLE "Unclosed #1"#, "\"Unclosed #1"),
        (r#"TITLE   "Spacey #9"   # trailing"#, "Spacey #9"),
        (r#"title "Lowercase #7" # ok"#, "Lowercase #7"),
    ];

    for (title_line, expected) in cases {
        let cube = build_cube_with_title(title_line);
        let parsed = parse_cube_lut(&cube, "lut_test", "Fallback Name")
            .unwrap_or_else(|e| panic!("failed to parse {title_line}: {e}"));
        eprintln!("[Issue #709] LINE={title_line} => TITLE={:?}", parsed.title);
        assert_eq!(parsed.title, expected, "mismatch for {title_line}");
        assert_eq!(parsed.size, 2);
        assert_eq!(parsed.domain_min, [0.0, 0.0, 0.0]);
        assert_eq!(parsed.domain_max, [1.0, 1.0, 1.0]);
        assert_eq!(parsed.data.len(), 24);
    }
}

#[test]
fn scenario_2_sht_roundtrip_and_rgba_grading_consistency() {
    let dir = ScratchDir::new("sht_lut");
    let img_path = dir.path("frame.png");
    let img = image::RgbaImage::from_pixel(16, 16, image::Rgba([128, 128, 128, 255]));
    img.save(&img_path).expect("save png");

    let cube_text = build_cube_with_title(r#"TITLE "Golden #D65" # master"#);
    let entry = CustomLutEntry {
        id: "custom_golden_d65".to_string(),
        title: "Fallback".to_string(),
        cube_text: cube_text.clone(),
    };
    entry.validate().expect("custom lut entry valid");

    let mut custom_map = BTreeMap::new();
    custom_map.insert(entry.id.clone(), entry.clone());
    let resolved = resolve_cube_lut(&entry.id, &custom_map).expect("resolved custom lut");
    assert_eq!(resolved.title, "Golden #D65");

    // Verify actual RGBA color grading output matches a plain-title copy identically.
    let plain_cube = build_cube_with_title(r#"TITLE "Golden Plain""#);
    let plain = parse_cube_lut(&plain_cube, "plain", "Fallback").expect("parse plain");
    let mut px_a = vec![40u8, 120, 200, 255, 220, 180, 60, 255];
    let mut px_b = px_a.clone();
    apply_cube_lut_rgba(&mut px_a, resolved.as_ref(), 1.0);
    apply_cube_lut_rgba(&mut px_b, &plain, 1.0);
    assert_eq!(px_a, px_b, "color grading pixels must match identically");

    // Persist inside .sht and reload cleanly.
    let app = ShitateyaApp::with_in_memory_presets();
    let created = app
        .create_project(
            "Issue 709 Cube Title".to_string(),
            CanvasSpec {
                width: 64,
                height: 64,
                fps: 24,
                background_hex: "#181e2a".to_string(),
            },
            "test",
        )
        .expect("create project");
    let pid = created.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        TimelineClip {
            id: "c1".to_string(),
            name: "Sample".to_string(),
            source_path: img_path.to_string_lossy().into_owned(),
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
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        },
        ClipPlacementMode::Exact,
        "test",
    )
    .expect("add clip");

    app.timeline_flows()
        .upsert_custom_lut(&pid, entry.clone())
        .expect("upsert custom lut");
    app.timeline_flows()
        .set_clip_advanced_color(
            &pid,
            "c1",
            Some(ClipAdvancedColorSpec {
                lut: Some(ClipLutSpec {
                    selected_lut_id: Some(entry.id.clone()),
                    intensity: 1.0,
                    bypassed: false,
                }),
                ..ClipAdvancedColorSpec::default()
            }),
        )
        .expect("set lut");

    let sht_path = dir.path("issue709.sht");
    app.save_project_to_path(&pid, sht_path.to_str().expect("utf8"))
        .expect("save .sht");

    let reloaded = ShitateyaApp::with_in_memory_presets();
    let loaded = reloaded
        .open_project_from_path(sht_path.to_str().expect("utf8"), "test")
        .expect("reopen .sht");
    let tl = reloaded
        .get_timeline(&loaded.document.id)
        .expect("get timeline");
    let reloaded_lut = resolve_cube_lut(&entry.id, &tl.custom_luts).expect("reloaded custom lut");
    assert_eq!(reloaded_lut.title, "Golden #D65");
}
