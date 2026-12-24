//! 利用者シナリオ: 非破壊 SVG ベクター読み込み・12.5 倍拡大合成・色調整・全形式書き出し・
//! 破損／悪意ある入力の安全拒否（#1225 Part 2: CLI / MCP 往復 E2E）。

use std::fs;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{DynamicImage, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::render::domain::MAX_SVG_BYTES;
use shitateya_core::shared::image_io::decode_image_file;
use shitateya_lib::headless::{run_cli, McpSession};

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_svg_e2e_1225_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create workspace");
        let root = fs::canonicalize(&root).unwrap_or(root);
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    fn list_files(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Ok(entries) = fs::read_dir(&self.root) {
            for entry in entries.flatten() {
                out.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        out.sort();
        out
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn s(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

struct Mcp<'a> {
    session: McpSession<'a>,
    seq: AtomicU32,
}

impl<'a> Mcp<'a> {
    fn new(app: &'a ShitateyaApp) -> Self {
        Self {
            session: McpSession::new(app),
            seq: AtomicU32::new(1),
        }
    }

    fn call_raw(&self, name: &str, args: Value) -> Value {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        let parsed = self
            .session
            .handle_line(&req.to_string())
            .expect("mcp responds");
        parsed["result"].clone()
    }

    fn call_ok(&self, name: &str, args: Value) -> Value {
        let res = self.call_raw(name, args);
        assert_eq!(
            res["isError"], false,
            "MCP tool '{name}' unexpectedly failed: {res}"
        );
        res["structuredContent"].clone()
    }

    fn call_err_message(&self, name: &str, args: Value) -> String {
        let res = self.call_raw(name, args);
        assert_eq!(
            res["isError"], true,
            "MCP tool '{name}' unexpectedly succeeded: {res}"
        );
        if let Some(msg) = res["content"]
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(|item| item["text"].as_str())
        {
            return msg.to_string();
        }
        res.to_string()
    }
}

fn sample_logo_svg() -> &'static str {
    r##"<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="brandGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e88e5"/>
      <stop offset="100%" stop-color="#00acc1"/>
    </linearGradient>
  </defs>
  <circle cx="32" cy="32" r="24" fill="url(#brandGrad)"/>
  <line x1="8" y1="56" x2="56" y2="8" stroke="#ffffff" stroke-width="4" stroke-linecap="round"/>
</svg>"##
}

fn edge_transition_width_10_90(rgba: &RgbaImage, y_range: Range<u32>, x_end: u32) -> f64 {
    let mut sum = 0.0;
    let mut count = 0usize;
    for y in y_range {
        let mut w = 0u32;
        for x in 0..x_end {
            let a = rgba.get_pixel(x, y).0[3];
            if a > 25 && a < 230 {
                w += 1;
            }
        }
        sum += f64::from(w);
        count += 1;
    }
    sum / count.max(1) as f64
}

fn max_horizontal_luma_gradient(img: &DynamicImage, y_range: Range<u32>, x_end: u32) -> f64 {
    let rgba = img.to_rgba8();
    let visible_luma = |x: u32, y: u32| -> f64 {
        let [r, g, b, a] = rgba.get_pixel(x, y).0;
        let alpha = f64::from(a) / 255.0;
        alpha * (0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b))
    };
    let mut sum_peak = 0.0;
    let mut count = 0usize;
    for y in y_range {
        let mut peak = 0.0f64;
        for x in 1..x_end {
            let g = (visible_luma(x, y) - visible_luma(x - 1, y)).abs();
            if g > peak {
                peak = g;
            }
        }
        sum_peak += peak;
        count += 1;
    }
    sum_peak / count.max(1) as f64
}

fn max_abs_pixel_diff(a: &RgbaImage, b: &RgbaImage) -> u8 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimension mismatch");
    a.as_raw()
        .iter()
        .zip(b.as_raw().iter())
        .map(|(&x, &y)| x.abs_diff(y))
        .max()
        .unwrap_or(0)
}

fn mean_abs_pixel_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimension mismatch");
    let sum: u64 = a
        .as_raw()
        .iter()
        .zip(b.as_raw().iter())
        .map(|(&x, &y)| u64::from(x.abs_diff(y)))
        .sum();
    sum as f64 / a.as_raw().len().max(1) as f64
}

fn has_svg_rejection_reason(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    msg.contains("スクリプト")
        || msg.contains("DTD")
        || msg.contains("ENTITY")
        || msg.contains("エンティティ")
        || msg.contains("拡張子")
        || msg.contains("外部")
        || msg.contains("危険な URI")
        || msg.contains("圧縮形式")
        || msg.contains("SVGZ")
        || msg.contains("上限")
        || msg.contains("閉じられていません")
        || msg.contains("認識できません")
        || lower.contains("<script>")
        || lower.contains("dtd")
        || lower.contains("entity")
        || lower.contains("not recognized")
        || lower.contains("extension")
}

fn cli(args: &[String]) -> i32 {
    run_cli(args)
}

fn cli_str(args: &[&str]) -> i32 {
    let owned: Vec<String> = args.iter().map(|v| (*v).to_string()).collect();
    cli(&owned)
}

#[test]
fn scenario_2_mcp_and_cli_svg_12_5x_upscale_rotate_adjust_export_roundtrip() {
    let ws = Workspace::new("roundtrip");
    let svg_path = ws.path("brand_logo.svg");
    let svg_upper_path = ws.path("BRAND_MARK.SVG");
    let original_bytes = sample_logo_svg().as_bytes().to_vec();
    fs::write(&svg_path, &original_bytes).expect("write svg");
    fs::write(&svg_upper_path, &original_bytes).expect("write uppercase SVG");

    let svg_project = ws.path("svg_logo_800.sht");
    let raster_project = ws.path("raster_logo_800.sht");
    let upper_project = ws.path("svg_upper_800.sht");
    let raster_src_png = ws.path("logo_64_raster.png");

    // Create a 64x64 raster baseline from the same SVG (simulating legacy pre-raster workflow).
    let raster_base_proj = ws.path("base_64.sht");
    let app = ShitateyaApp::new();
    let mcp = Mcp::new(&app);
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": s(&raster_base_proj),
            "name": "Base64",
            "width": 64,
            "height": 64,
            "fps": 30,
            "background_hex": "#00000000"
        }),
    );
    mcp.call_ok(
        "add_media_assets",
        json!({ "project_path": s(&raster_base_proj), "paths": [s(&svg_path)] }),
    );
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": s(&raster_base_proj),
            "name": "Logo64",
            "kind": "image",
            "source_path": s(&svg_path)
        }),
    );
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&raster_base_proj),
            "output_path": s(&raster_src_png),
            "format": "png"
        }),
    );

    // 1. MCP import of 64x64 SVG into 800x800 canvas and preflight check.
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": s(&svg_project),
            "name": "SVG Logo 800",
            "width": 800,
            "height": 800,
            "fps": 30,
            "background_hex": "#00000000"
        }),
    );
    let media_res = mcp.call_ok(
        "add_media_assets",
        json!({ "project_path": s(&svg_project), "paths": [s(&svg_path)] }),
    );
    let asset = media_res["added_assets"]
        .as_array()
        .and_then(|arr| arr.first())
        .expect("added svg asset");
    assert_eq!(asset["kind"], "image");
    assert_eq!(asset["width"], 64);
    assert_eq!(asset["height"], 64);

    let add_res = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": s(&svg_project),
            "name": "BrandLogo",
            "kind": "image",
            "source_path": s(&svg_path)
        }),
    );
    let svg_layer_id = add_res["added_layer_id"]
        .as_str()
        .expect("added layer id")
        .to_string();

    let preflight = mcp.call_ok(
        "preflight_project",
        json!({ "project_path": s(&svg_project) }),
    );
    let issues = preflight["issues"].as_array().cloned().unwrap_or_default();
    assert!(
        issues.is_empty(),
        "valid SVG must pass preflight_project without issues: {preflight}"
    );
    let warnings = preflight["warnings"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert!(
        warnings
            .iter()
            .all(|w| !w.to_string().to_lowercase().contains("svg")),
        "valid SVG must not trigger SVG preflight warnings: {warnings:?}"
    );

    // 2. 12.5x upscale (unrotated) for horizontal transition-width comparison vs 64x64 raster upscale.
    mcp.call_ok(
        "set_layer_transform",
        json!({
            "project_path": s(&svg_project),
            "layer_id": svg_layer_id,
            "scale_x": 12.5,
            "scale_y": 12.5,
            "rotation_deg": 0.0
        }),
    );
    let svg_png_path = ws.path("svg_800.png");
    let svg_psd_path = ws.path("svg_800.psd");
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&svg_project),
            "output_path": s(&svg_png_path),
            "format": "png"
        }),
    );
    mcp.call_ok(
        "export_psd",
        json!({
            "project_path": s(&svg_project),
            "output_path": s(&svg_psd_path)
        }),
    );

    // Raster baseline project at identical 12.5x upscale.
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": s(&raster_project),
            "name": "Raster Logo 800",
            "width": 800,
            "height": 800,
            "fps": 30,
            "background_hex": "#00000000"
        }),
    );
    mcp.call_ok(
        "add_media_assets",
        json!({ "project_path": s(&raster_project), "paths": [s(&raster_src_png)] }),
    );
    let raster_add = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": s(&raster_project),
            "name": "RasterLogo",
            "kind": "image",
            "source_path": s(&raster_src_png)
        }),
    );
    let raster_layer_id = raster_add["added_layer_id"]
        .as_str()
        .expect("raster layer id")
        .to_string();
    mcp.call_ok(
        "set_layer_transform",
        json!({
            "project_path": s(&raster_project),
            "layer_id": raster_layer_id,
            "scale_x": 12.5,
            "scale_y": 12.5,
            "rotation_deg": 0.0
        }),
    );
    let raster_png_path = ws.path("raster_800.png");
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&raster_project),
            "output_path": s(&raster_png_path),
            "format": "png"
        }),
    );

    let svg_rgba = decode_image_file(&svg_png_path)
        .expect("decode svg png")
        .to_rgba8();
    let raster_rgba = decode_image_file(&raster_png_path)
        .expect("decode raster png")
        .to_rgba8();
    assert_eq!(svg_rgba.dimensions(), (800, 800));
    assert_eq!(raster_rgba.dimensions(), (800, 800));

    let svg_transition = edge_transition_width_10_90(&svg_rgba, 340..460, 260);
    let raster_transition = edge_transition_width_10_90(&raster_rgba, 340..460, 260);
    println!(
        "12.5x edge transition width (10%-90% alpha): svg={svg_transition:.2}px raster={raster_transition:.2}px"
    );
    assert!(
        svg_transition <= 2.5 && svg_transition < raster_transition * 0.55,
        "SVG 12.5x edge must stay razor-sharp: svg={svg_transition:.2}px vs raster={raster_transition:.2}px"
    );

    // Transparent corners preserved (alpha == 0).
    for (cx, cy) in [(0, 0), (799, 0), (0, 799), (799, 799)] {
        assert_eq!(
            svg_rgba.get_pixel(cx, cy).0[3],
            0,
            "corner ({cx},{cy}) must remain transparent"
        );
    }

    // PSD export header + composite round-trip parity with PNG export (max diff <= 1).
    let psd_bytes = fs::read(&svg_psd_path).expect("read psd bytes");
    assert!(psd_bytes.starts_with(b"8BPS"), "PSD must have 8BPS header");
    let psd_w = u32::from_be_bytes(psd_bytes[18..22].try_into().unwrap());
    let psd_h = u32::from_be_bytes(psd_bytes[14..18].try_into().unwrap());
    assert_eq!((psd_w, psd_h), (800, 800));
    let psd_reimport_proj = ws.path("psd_reimport.sht");
    let psd_reimport_png = ws.path("psd_reimport.png");
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": s(&psd_reimport_proj),
            "name": "PsdReimport",
            "width": 800,
            "height": 800,
            "fps": 30,
            "background_hex": "#00000000"
        }),
    );
    mcp.call_ok(
        "import_psd",
        json!({
            "project_path": s(&psd_reimport_proj),
            "psd_path": s(&svg_psd_path)
        }),
    );
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&psd_reimport_proj),
            "output_path": s(&psd_reimport_png),
            "format": "png"
        }),
    );
    let psd_rgba = decode_image_file(&psd_reimport_png)
        .expect("decode psd reimport png")
        .to_rgba8();
    let psd_diff = max_abs_pixel_diff(&svg_rgba, &psd_rgba);
    assert!(
        psd_diff <= 1,
        "PNG and PSD composite must match within 1 (got max diff {psd_diff})"
    );

    // 3. Reload .sht in a fresh ShitateyaApp session and verify source_path preservation & exact re-export.
    let fresh_app = ShitateyaApp::new();
    let fresh_mcp = Mcp::new(&fresh_app);
    let inspected = fresh_mcp.call_ok(
        "inspect_project",
        json!({ "project_path": s(&svg_project) }),
    );
    let reloaded_source = inspected["project"]["layers"][0]["source_path"]
        .as_str()
        .expect("reloaded source_path");
    assert_eq!(reloaded_source, s(&svg_path));
    let reloaded_png = ws.path("svg_800_reloaded.png");
    fresh_mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&svg_project),
            "output_path": s(&reloaded_png),
            "format": "png"
        }),
    );
    let reloaded_rgba = decode_image_file(&reloaded_png)
        .expect("decode reloaded png")
        .to_rgba8();
    assert_eq!(
        max_abs_pixel_diff(&svg_rgba, &reloaded_rgba),
        0,
        "reloaded .sht re-export must be pixel-identical"
    );

    // 4. Lossy/opaque format exports (JPEG, WebP, AVIF) on crisp dark background vs raster upscale.
    for (proj, layer_id, label) in [
        (&svg_project, &svg_layer_id, "svg"),
        (&raster_project, &raster_layer_id, "raster"),
    ] {
        // Export JPEG/WebP/AVIF directly from 800x800 canvas (non-empty + 800x800 + sharper gradient).
        for (fmt, ext) in [("jpeg", "jpg"), ("webp", "webp"), ("avif", "avif")] {
            let out_path = ws.path(&format!("{label}_800.{ext}"));
            mcp.call_ok(
                "export_image",
                json!({
                    "project_path": s(proj),
                    "output_path": s(&out_path),
                    "format": fmt
                }),
            );
            assert!(
                fs::metadata(&out_path).expect("output meta").len() > 0,
                "{label} {fmt} output must be non-empty"
            );
        }
        let _ = layer_id;
    }
    for (fmt, ext) in [("jpeg", "jpg"), ("webp", "webp"), ("avif", "avif")] {
        let svg_img = decode_image_file(&ws.path(&format!("svg_800.{ext}"))).expect("decode svg");
        let raster_img =
            decode_image_file(&ws.path(&format!("raster_800.{ext}"))).expect("decode raster");
        assert_eq!((svg_img.width(), svg_img.height()), (800, 800));
        assert_eq!((raster_img.width(), raster_img.height()), (800, 800));
        let svg_grad = max_horizontal_luma_gradient(&svg_img, 340..460, 260);
        let raster_grad = max_horizontal_luma_gradient(&raster_img, 340..460, 260);
        println!("12.5x {fmt} peak edge gradient: svg={svg_grad:.2} raster={raster_grad:.2}");
        assert!(
            svg_grad > raster_grad * 1.4,
            "{fmt} SVG edge gradient must clearly beat raster upscale: svg={svg_grad:.2} vs raster={raster_grad:.2}"
        );
    }

    // 5. Rotation (33 deg) + color adjustment actually alters SVG pixels cleanly.
    mcp.call_ok(
        "set_layer_transform",
        json!({
            "project_path": s(&svg_project),
            "layer_id": svg_layer_id,
            "scale_x": 12.5,
            "scale_y": 12.5,
            "rotation_deg": 33.0
        }),
    );
    let rotated_png = ws.path("svg_800_rot33.png");
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&svg_project),
            "output_path": s(&rotated_png),
            "format": "png"
        }),
    );
    let rotated_rgba = decode_image_file(&rotated_png)
        .expect("decode rotated")
        .to_rgba8();
    assert!(
        mean_abs_pixel_diff(&svg_rgba, &rotated_rgba) > 1.0,
        "rotation 33 deg must visibly transform SVG pixels"
    );

    mcp.call_ok(
        "apply_adjustment",
        json!({
            "project_path": s(&svg_project),
            "exposure": 0.9,
            "saturation": -0.6
        }),
    );
    let adjusted_png = ws.path("svg_800_rot33_adj.png");
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&svg_project),
            "output_path": s(&adjusted_png),
            "format": "png"
        }),
    );
    let adjusted_rgba = decode_image_file(&adjusted_png)
        .expect("decode adjusted")
        .to_rgba8();
    assert!(
        mean_abs_pixel_diff(&rotated_rgba, &adjusted_rgba) > 2.0,
        "color adjustment must visibly affect SVG pixels"
    );

    // 6. Uppercase .SVG via CLI round-trip (init -> apply add_media_assets/add_layer/set_layer_transform -> export-image -> inspect).
    assert_eq!(
        cli_str(&[
            "init",
            &s(&upper_project),
            "--name",
            "UpperSVG",
            "--width",
            "800",
            "--height",
            "800",
        ]),
        0
    );
    let add_media_arg = json!({ "paths": [s(&svg_upper_path)] }).to_string();
    assert_eq!(
        cli_str(&[
            "apply",
            &s(&upper_project),
            "add_media_assets",
            &add_media_arg
        ]),
        0
    );
    let add_layer_arg = json!({
        "name": "UpperBrand",
        "kind": "image",
        "source_path": s(&svg_upper_path)
    })
    .to_string();
    assert_eq!(
        cli_str(&["apply", &s(&upper_project), "add_layer", &add_layer_arg]),
        0
    );
    assert_eq!(cli_str(&["inspect", &s(&upper_project)]), 0);
    let upper_inspected = fresh_mcp.call_ok(
        "inspect_project",
        json!({ "project_path": s(&upper_project) }),
    );
    assert_eq!(upper_inspected["project"]["media_pool"][0]["kind"], "image");
    assert_eq!(upper_inspected["project"]["media_pool"][0]["width"], 64);
    assert_eq!(upper_inspected["project"]["media_pool"][0]["height"], 64);
    let upper_layer_id = upper_inspected["project"]["layers"][0]["id"]
        .as_str()
        .expect("upper layer id")
        .to_string();
    let xform_arg = json!({
        "layer_id": upper_layer_id,
        "scale_x": 12.5,
        "scale_y": 12.5
    })
    .to_string();
    assert_eq!(
        cli_str(&[
            "apply",
            &s(&upper_project),
            "set_layer_transform",
            &xform_arg
        ]),
        0
    );
    let upper_png = ws.path("upper_800.png");
    assert_eq!(
        cli_str(&["export-image", &s(&upper_project), &s(&upper_png)]),
        0
    );
    let upper_img = decode_image_file(&upper_png).expect("decode upper svg png");
    assert_eq!((upper_img.width(), upper_img.height()), (800, 800));
    let upper_grad = max_horizontal_luma_gradient(&upper_img, 340..460, 260);
    let raster_grad = max_horizontal_luma_gradient(
        &decode_image_file(&raster_png_path).expect("decode raster"),
        340..460,
        260,
    );
    println!("12.5x uppercase .SVG CLI peak edge gradient: upper={upper_grad:.2} raster={raster_grad:.2}");
    assert!(
        upper_grad > raster_grad * 1.4,
        "uppercase .SVG CLI render must stay sharp vs raster upscale: upper={upper_grad:.2} vs raster={raster_grad:.2}"
    );

    // 7. Original SVG files remain byte-for-byte untouched.
    assert_eq!(fs::read(&svg_path).expect("read svg"), original_bytes);
    assert_eq!(
        fs::read(&svg_upper_path).expect("read uppercase svg"),
        original_bytes
    );
}

#[test]
fn scenario_3_mcp_and_cli_reject_malicious_or_corrupt_svgs_without_destroying_state() {
    let ws = Workspace::new("reject_guard");
    let valid_svg = ws.path("valid.svg");
    fs::write(&valid_svg, sample_logo_svg()).expect("write valid svg");

    let proj_path = ws.path("protected.sht");
    let existing_png = ws.path("output.png");
    let existing_psd = ws.path("output.psd");

    let app = ShitateyaApp::new();
    let mcp = Mcp::new(&app);
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": s(&proj_path),
            "name": "Protected",
            "width": 256,
            "height": 256,
            "fps": 30
        }),
    );
    mcp.call_ok(
        "add_media_assets",
        json!({ "project_path": s(&proj_path), "paths": [s(&valid_svg)] }),
    );
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": s(&proj_path),
            "name": "ValidLogo",
            "kind": "image",
            "source_path": s(&valid_svg)
        }),
    );
    mcp.call_ok(
        "export_image",
        json!({
            "project_path": s(&proj_path),
            "output_path": s(&existing_png),
            "format": "png"
        }),
    );
    mcp.call_ok(
        "export_psd",
        json!({
            "project_path": s(&proj_path),
            "output_path": s(&existing_psd)
        }),
    );

    let proj_bytes_before = fs::read(&proj_path).expect("proj bytes before");
    let png_bytes_before = fs::read(&existing_png).expect("png bytes before");
    let psd_bytes_before = fs::read(&existing_psd).expect("psd bytes before");
    let inspected_before = mcp.call_ok("inspect_project", json!({ "project_path": s(&proj_path) }));

    // Prepare malicious / corrupt SVG payloads.
    let mut bad_cases: Vec<(&str, Vec<u8>)> = vec![
        (
            "script.svg",
            br##"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><script>alert(1)</script><rect width="32" height="32" fill="#000"/></svg>"##.to_vec(),
        ),
        (
            "entity.svg",
            br#"<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><text>&xxe;</text></svg>"#.to_vec(),
        ),
        (
            "external_uri.svg",
            br#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><use href="https://example.com/a.svg#x"/></svg>"#.to_vec(),
        ),
        (
            "data_uri.svg",
            br#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><a href="data:image/svg+xml;base64,PHN2Zz4="><rect width="32" height="32"/></a></svg>"#.to_vec(),
        ),
        (
            "spoof_png_as_svg.svg",
            png_bytes_before.clone(),
        ),
        (
            "spoof_svg_as_png.png",
            sample_logo_svg().as_bytes().to_vec(),
        ),
        (
            "gzip_svgz.svg",
            vec![0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00],
        ),
        (
            "broken_xml.svg",
            br#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32""#.to_vec(),
        ),
    ];
    let mut oversized = String::from(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32"/>"#,
    );
    oversized.push_str(&" ".repeat(MAX_SVG_BYTES + 128));
    oversized.push_str("</svg>");
    bad_cases.push(("oversized.svg", oversized.into_bytes()));

    // 1. Every bad payload must be rejected by both MCP and CLI with explicit SVG reason.
    for (filename, bytes) in &bad_cases {
        let p = ws.path(filename);
        fs::write(&p, bytes).expect("write bad case");

        let msg = mcp.call_err_message(
            "add_media_assets",
            json!({ "project_path": s(&proj_path), "paths": [s(&p)] }),
        );
        assert!(
            has_svg_rejection_reason(&msg),
            "MCP rejection for {filename} lacked explicit SVG reason: {msg}"
        );

        let arg = json!({ "paths": [s(&p)] }).to_string();
        let code = cli_str(&["apply", &s(&proj_path), "add_media_assets", &arg]);
        assert_eq!(
            code, 1,
            "CLI must reject {filename} with runtime error exit code 1 (not arg error 2)"
        );
    }

    // Verify project bytes and logical state remain completely untouched after import rejections.
    assert_eq!(fs::read(&proj_path).expect("proj after"), proj_bytes_before);
    let inspected_after_imports =
        mcp.call_ok("inspect_project", json!({ "project_path": s(&proj_path) }));
    assert_eq!(
        inspected_after_imports["project"]["media_pool"],
        inspected_before["project"]["media_pool"]
    );
    assert_eq!(
        inspected_after_imports["project"]["layers"],
        inspected_before["project"]["layers"]
    );

    // 2. Overwrite valid.svg with malicious <script> content and attempt re-export to the EXACT SAME
    //    existing output.png / output.psd paths via both MCP and CLI.
    let files_before_export = ws.list_files();
    fs::write(
        &valid_svg,
        br#"<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><script>alert(1)</script><circle cx="16" cy="16" r="10"/></svg>"#,
    )
    .expect("overwrite svg with script");

    let png_err = mcp.call_err_message(
        "export_image",
        json!({
            "project_path": s(&proj_path),
            "output_path": s(&existing_png),
            "format": "png"
        }),
    );
    assert!(
        has_svg_rejection_reason(&png_err),
        "export_image rejection lacked explicit SVG reason: {png_err}"
    );
    let psd_err = mcp.call_err_message(
        "export_psd",
        json!({
            "project_path": s(&proj_path),
            "output_path": s(&existing_psd)
        }),
    );
    assert!(
        has_svg_rejection_reason(&psd_err),
        "export_psd rejection lacked explicit SVG reason: {psd_err}"
    );

    assert_eq!(
        cli_str(&["export-image", &s(&proj_path), &s(&existing_png)]),
        1
    );
    assert_eq!(
        cli_str(&["export-psd", &s(&proj_path), &s(&existing_psd)]),
        1
    );

    // 3. Existing .sht, output.png, output.psd bytes unchanged and zero leftover temp files.
    assert_eq!(fs::read(&proj_path).expect("proj final"), proj_bytes_before);
    assert_eq!(
        fs::read(&existing_png).expect("png final"),
        png_bytes_before
    );
    assert_eq!(
        fs::read(&existing_psd).expect("psd final"),
        psd_bytes_before
    );
    assert_eq!(
        ws.list_files(),
        files_before_export,
        "no leftover temporary files may remain in output directory"
    );
}
