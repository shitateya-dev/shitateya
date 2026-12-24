//! End-to-end scenario tests for Issue #1335:
//! Pure-Rust CIELAB optimal transport color match transfer & `.cube` 3D LUT
//! distillation / tetrahedral interpolation across CLI (`color-transfer`),
//! MCP (`shitateya_color_transfer_lut`, catalog 148 / full 151 /
//! `--toolset color` 12 / `--toolset core,color` 19), and Tauri IPC
//! (`shitateya_color_transfer_lut`).

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::codecs::webp::WebPEncoder;
use image::{ExtendedColorType, ImageEncoder, ImageFormat, RgbImage, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::domain::{default_mcp_tools, McpToolExposureConfig};
use shitateya_core::features::render::domain::{
    delta_e76, parse_cube_lut, srgb_u8_to_cielab, MAX_CUBE_LUT_TEXT_BYTES,
};
use shitateya_core::shared::image_io::{decode_avif_bytes, encode_avif_rgba8, is_avif_bytes};
use shitateya_lib::commands::color_transfer_lut::shitateya_color_transfer_lut;
use shitateya_lib::contracts::ColorTransferLutInput;
use shitateya_lib::headless::McpSession;

static TEMP_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(prefix: &str) -> Self {
        let seq = TEMP_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "shitateya-lut-e2e-1335-{prefix}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn join(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn read_file_bytes(path: &Path) -> Vec<u8> {
    fs::read(path).expect("read file for exact byte comparison")
}

fn count_temp_remnants(dir: &Path) -> usize {
    fs::read_dir(dir)
        .expect("read dir for remnant check")
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .contains(".shitateya-lut-")
        })
        .count()
}

fn shitateya_bin() -> &'static str {
    env!("CARGO_BIN_EXE_shitateya")
}

fn run_cli(args: &[&str]) -> (i32, String, String) {
    let out = Command::new(shitateya_bin())
        .args(args)
        .output()
        .expect("spawn shitateya cli");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    )
}

fn run_mcp_stdio(args: &[&str], requests: &[Value]) -> (i32, Vec<Value>, String) {
    let mut child = Command::new(shitateya_bin())
        .arg("mcp")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn shitateya mcp");

    {
        let stdin = child.stdin.as_mut().expect("mcp stdin");
        for req in requests {
            writeln!(stdin, "{}", serde_json::to_string(req).unwrap()).expect("write request");
        }
    }

    let output = child.wait_with_output().expect("wait mcp");
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let parsed: Vec<Value> = stdout
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).expect("valid JSON-RPC line"))
        .collect();
    (output.status.code().unwrap_or(-1), parsed, stderr)
}

fn mcp_call_in_process(
    session: &McpSession<'_>,
    tool_name: &str,
    args: Value,
) -> Result<Value, String> {
    let line = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": tool_name,
            "arguments": args
        }
    });
    let line_str = serde_json::to_string(&line).unwrap();
    let resp: Value = session
        .handle_line(&line_str)
        .expect("in-process MCP response");
    if resp["result"]["isError"] == true {
        return Err(resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("unknown error")
            .to_string());
    }
    if !resp["error"].is_null() {
        return Err(resp["error"]["message"]
            .as_str()
            .unwrap_or("unknown rpc error")
            .to_string());
    }
    let text = resp["result"]["content"][0]["text"]
        .as_str()
        .expect("content text");
    serde_json::from_str(text).map_err(|e| format!("parse tool JSON: {e} ({text})"))
}

fn call_ipc(input: ColorTransferLutInput) -> Result<Value, String> {
    tauri::async_runtime::block_on(shitateya_color_transfer_lut(input))
        .map(|dto| serde_json::to_value(dto).expect("serialize DTO"))
        .map_err(|err| format!("{err:?}"))
}

fn write_png(path: &Path, img: &RgbaImage) {
    let mut buf = Vec::new();
    PngEncoder::new(&mut buf)
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::Rgba8,
        )
        .expect("encode png");
    fs::write(path, buf).expect("write png");
}

fn write_jpeg(path: &Path, img: &RgbaImage) {
    let rgb = RgbImage::from_fn(img.width(), img.height(), |x, y| {
        let p = img.get_pixel(x, y);
        image::Rgb([p[0], p[1], p[2]])
    });
    let mut buf = Vec::new();
    JpegEncoder::new_with_quality(&mut buf, 92)
        .encode_image(&rgb)
        .expect("encode jpeg");
    fs::write(path, buf).expect("write jpeg");
}

fn write_webp_lossless(path: &Path, img: &RgbaImage) {
    let mut buf = Vec::new();
    WebPEncoder::new_lossless(&mut buf)
        .encode(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::Rgba8,
        )
        .expect("encode webp");
    fs::write(path, buf).expect("write webp");
}

fn write_avif(path: &Path, img: &RgbaImage) {
    let bytes =
        encode_avif_rgba8(img.width(), img.height(), img.as_raw(), 85, 8).expect("encode avif");
    fs::write(path, bytes).expect("write avif");
}

fn make_cool_scene(w: u32, h: u32) -> RgbaImage {
    RgbaImage::from_fn(w, h, |x, y| {
        let fx = x as f64 / (w.saturating_sub(1).max(1) as f64);
        let fy = y as f64 / (h.saturating_sub(1).max(1) as f64);
        let wave = ((x * 7 + y * 13) % 19) as f64 / 18.0;
        let r = (24.0 + 48.0 * fx + 18.0 * wave).round().clamp(0.0, 255.0) as u8;
        let g = (75.0 + 62.0 * fy + 24.0 * fx).round().clamp(0.0, 255.0) as u8;
        let b = (150.0 + 70.0 * (1.0 - fy) + 20.0 * wave)
            .round()
            .clamp(0.0, 255.0) as u8;
        Rgba([r, g, b, 255])
    })
}

fn make_warm_reference(w: u32, h: u32) -> RgbaImage {
    RgbaImage::from_fn(w, h, |x, y| {
        let fx = x as f64 / (w.saturating_sub(1).max(1) as f64);
        let fy = y as f64 / (h.saturating_sub(1).max(1) as f64);
        let tex = ((x * 11 + y * 5) % 17) as f64 / 16.0;
        let r = (185.0 + 55.0 * fx + 12.0 * tex).round().clamp(0.0, 255.0) as u8;
        let g = (118.0 + 58.0 * (1.0 - fy) + 18.0 * tex)
            .round()
            .clamp(0.0, 255.0) as u8;
        let b = (40.0 + 44.0 * fy + 15.0 * fx).round().clamp(0.0, 255.0) as u8;
        Rgba([r, g, b, 255])
    })
}

fn make_low_variance_source(w: u32, h: u32) -> RgbaImage {
    RgbaImage::from_fn(w, h, |x, y| {
        let dx = (x % 4) as u8;
        let dy = (y % 4) as u8;
        Rgba([116 + dx * 2, 120 + dy * 2, 126 + (dx ^ dy), 255])
    })
}

fn make_high_variance_ref(w: u32, h: u32) -> RgbaImage {
    RgbaImage::from_fn(w, h, |x, y| {
        let right = x >= w / 2;
        let bottom = y >= h / 2;
        match (right, bottom) {
            (false, false) => Rgba([22, 35, 70, 255]),
            (true, false) => Rgba([240, 200, 60, 255]),
            (false, true) => Rgba([30, 175, 195, 255]),
            (true, true) => Rgba([235, 70, 95, 255]),
        }
    })
}

fn make_alpha_test_image(w: u32, h: u32, hidden_rgb: [u8; 3]) -> RgbaImage {
    RgbaImage::from_fn(w, h, |x, y| {
        if x < w / 3 {
            Rgba([hidden_rgb[0], hidden_rgb[1], hidden_rgb[2], 0])
        } else if x < (w * 2) / 3 {
            let r = (45 + (y * 3) % 80) as u8;
            let g = (100 + (x * 2) % 70) as u8;
            let b = (175 + (y * 2) % 60) as u8;
            Rgba([r, g, b, 128])
        } else {
            let r = (35 + (x * 4) % 90) as u8;
            let g = (90 + (y * 3) % 80) as u8;
            let b = (165 + ((x + y) * 2) % 65) as u8;
            Rgba([r, g, b, 255])
        }
    })
}

fn mean_lab(img: &RgbaImage) -> [f64; 3] {
    let mut sum = [0.0; 3];
    let mut n = 0_u64;
    for px in img.pixels() {
        if px[3] > 0 {
            let lab = srgb_u8_to_cielab([px[0], px[1], px[2]]);
            sum[0] += lab[0];
            sum[1] += lab[1];
            sum[2] += lab[2];
            n += 1;
        }
    }
    if n == 0 {
        [0.0; 3]
    } else {
        let inv = 1.0 / (n as f64);
        [sum[0] * inv, sum[1] * inv, sum[2] * inv]
    }
}

fn chroma_dist(a: [f64; 3], b: [f64; 3]) -> f64 {
    (a[1] - b[1]).hypot(a[2] - b[2])
}

fn compare_visible_rgb(a: &RgbaImage, b: &RgbaImage) -> (f64, u8) {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum = 0.0;
    let mut max_diff = 0_u8;
    let mut count = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        if pa[3] == 0 {
            continue;
        }
        for (&ca, &cb) in pa.0[..3].iter().zip(&pb.0[..3]) {
            let d = ca.abs_diff(cb);
            max_diff = max_diff.max(d);
            sum += f64::from(d);
            count += 1;
        }
    }
    let mean = if count == 0 {
        0.0
    } else {
        sum / (count as f64)
    };
    (mean, max_diff)
}

fn strip_nondeterministic(v: &Value, is_ipc: bool) -> Value {
    let mut out = v.clone();
    let obj = out.as_object_mut().expect("object report");
    obj.remove("elapsed_ms");
    obj.remove("elapsedMs");
    obj.remove("output_path");
    obj.remove("outputPath");
    obj.remove("output_cube_lut_path");
    obj.remove("outputCubeLutPath");
    if is_ipc {
        // Normalize camelCase DTO keys to snake_case for exact cross-path equality.
        let pairs = [
            ("sourceFormat", "source_format"),
            ("referenceFormat", "reference_format"),
            ("outputFormat", "output_format"),
            ("preserveLuminance", "preserve_luminance"),
            ("maxGain", "max_gain"),
            ("covarianceEps", "covariance_eps"),
            ("validSrcPixels", "valid_src_pixels"),
            ("validRefPixels", "valid_ref_pixels"),
            ("transparentPixels", "transparent_pixels"),
            ("alphaPreserved", "alpha_preserved"),
            ("deltaEBefore", "delta_e_before"),
            ("deltaEAfter", "delta_e_after"),
            ("deltaEReductionPct", "delta_e_reduction_pct"),
            ("covFrobeniusBefore", "cov_frobenius_before"),
            ("covFrobeniusAfter", "cov_frobenius_after"),
            ("meanAbsDeltaRgb", "mean_abs_delta_rgb"),
            ("lutGenerated", "lut_generated"),
            ("lutApplied", "lut_applied"),
            ("lutGridSize", "lut_grid_size"),
            ("lutBytes", "lut_bytes"),
            ("lutTitle", "lut_title"),
            ("outputBytes", "output_bytes"),
        ];
        for (camel, snake) in pairs {
            if let Some(val) = obj.remove(camel) {
                obj.insert(snake.to_string(), val);
            }
        }
    }
    out
}

fn assert_reports_equal(actual: &Value, expected: &Value, label: &str) {
    let a = actual.as_object().expect("actual report object");
    let e = expected.as_object().expect("expected report object");
    assert_eq!(
        a.len(),
        e.len(),
        "{label}: key count mismatch: {a:?} vs {e:?}"
    );
    for (k, ev) in e {
        let av = a
            .get(k)
            .unwrap_or_else(|| panic!("{label}: missing key {k}"));
        match (av.as_f64(), ev.as_f64()) {
            (Some(af), Some(ef)) if av.is_f64() || ev.is_f64() => {
                assert!(
                    (af - ef).abs() <= 1e-12,
                    "{label}: float mismatch on {k}: actual={af:?} vs expected={ef:?}"
                );
            }
            _ => {
                assert_eq!(av, ev, "{label}: mismatch on key {k}");
            }
        }
    }
}

fn make_minimal_png_with_header_dims(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    out.extend_from_slice(&(ihdr.len() as u32).to_be_bytes());
    out.extend_from_slice(b"IHDR");
    out.extend_from_slice(&ihdr);
    out.extend_from_slice(&[0, 0, 0, 0]);
    out
}

#[test]
fn s1_catalog_148_discovery_and_three_way_parity() {
    let tmp = TempDir::new("s1");
    let src_path = tmp.join("src_cool.png");
    let ref_path = tmp.join("ref_warm.png");
    write_png(&src_path, &make_cool_scene(48, 36));
    write_png(&ref_path, &make_warm_reference(40, 30));

    // Help & CLI info checks
    let (hcode, help_text, _) = run_cli(&["--help"]);
    assert_eq!(hcode, 0);
    assert!(help_text.contains("151 tools"));
    assert!(help_text.contains("148 operations"));
    assert!(help_text.contains("color-transfer"));

    let (icode, info_stdout, _) = run_cli(&["cli", "info"]);
    assert_eq!(icode, 0);
    let info: Value = serde_json::from_str(&info_stdout).expect("parse cli info");
    assert!(info["commands"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v == "color-transfer"));

    let (lcode, list_stdout, _) = run_cli(&["cli", "list-ops", "--json"]);
    assert_eq!(lcode, 0);
    let ops: Value = serde_json::from_str(&list_stdout).expect("parse list-ops");
    assert_eq!(ops["total_catalog_count"], 148);
    assert_eq!(ops["returned_count"], 148);
    assert_eq!(default_mcp_tools().len(), 148);

    // MCP exposure modes: compact (10, hidden), full (151), toolset color (12), core,color (19)
    let list_req = [json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})];
    let (c_code, compact, _) = run_mcp_stdio(&[], &list_req);
    assert_eq!(c_code, 0);
    let compact_tools = compact[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(compact_tools.len(), 10);
    assert!(!compact_tools
        .iter()
        .any(|t| t["name"] == "shitateya_color_transfer_lut"));

    let (f_code, full, _) = run_mcp_stdio(&["--tool-exposure", "full"], &list_req);
    assert_eq!(f_code, 0);
    assert_eq!(full[0]["result"]["tools"].as_array().unwrap().len(), 151);

    let (col_code, col_resp, _) = run_mcp_stdio(&["--toolset", "color"], &list_req);
    assert_eq!(col_code, 0);
    let col_tools = col_resp[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(col_tools.len(), 12);
    assert!(col_tools
        .iter()
        .any(|t| t["name"] == "shitateya_color_transfer_lut"));

    let (cc_code, cc_resp, _) = run_mcp_stdio(&["--toolset", "core,color"], &list_req);
    assert_eq!(cc_code, 0);
    assert_eq!(cc_resp[0]["result"]["tools"].as_array().unwrap().len(), 19);

    // Progressive discovery: search_tools (JA & EN) -> describe_tool -> call_tool
    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::with_exposure(&app, McpToolExposureConfig::default());
    for kw in ["カラーマッチ", "色味", "optimal transport", "tetrahedral"] {
        let found = mcp_call_in_process(&session, "search_tools", json!({ "query": kw }))
            .expect("search_tools succeeds");
        assert!(
            found["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["name"] == "shitateya_color_transfer_lut"),
            "search_tools({kw}) must return shitateya_color_transfer_lut"
        );
    }
    let desc = mcp_call_in_process(
        &session,
        "describe_tool",
        json!({ "name": "shitateya_color_transfer_lut" }),
    )
    .expect("describe_tool succeeds");
    assert_eq!(desc["category"], "color");

    // Transfer + 33^3 .cube 3-way parity: cli, compat top-level cli, mcp call_tool, mcp direct, ipc
    let cli_img = tmp.join("cli_out.png");
    let cli_cube = tmp.join("cli_out.cube");
    let compat_img = tmp.join("compat_out.png");
    let compat_cube = tmp.join("compat_out.cube");
    let mcp_img = tmp.join("mcp_out.png");
    let mcp_cube = tmp.join("mcp_out.cube");
    let mcp_direct_img = tmp.join("mcp_direct_out.png");
    let mcp_direct_cube = tmp.join("mcp_direct_out.cube");
    let ipc_img = tmp.join("ipc_out.png");
    let ipc_cube = tmp.join("ipc_out.cube");

    let (code, stdout, stderr) = run_cli(&[
        "cli",
        "color-transfer",
        "--source",
        src_path.to_str().unwrap(),
        "--reference",
        ref_path.to_str().unwrap(),
        "--output",
        cli_img.to_str().unwrap(),
        "--method",
        "optimal_transport",
        "--lut-grid-size",
        "33",
        "--output-cube",
        cli_cube.to_str().unwrap(),
        "--lut-title",
        "Warm Match",
        "--json",
    ]);
    assert_eq!(code, 0, "cli color-transfer stderr: {stderr}");
    let cli_rep: Value = serde_json::from_str(&stdout).expect("pure JSON stdout");

    let (code2, stdout2, stderr2) = run_cli(&[
        "color-transfer",
        "--source",
        src_path.to_str().unwrap(),
        "--reference",
        ref_path.to_str().unwrap(),
        "--output",
        compat_img.to_str().unwrap(),
        "--method",
        "optimal_transport",
        "--lut-grid-size",
        "33",
        "--output-cube",
        compat_cube.to_str().unwrap(),
        "--lut-title",
        "Warm Match",
        "--json",
    ]);
    assert_eq!(code2, 0, "compat color-transfer stderr: {stderr2}");
    let compat_rep: Value = serde_json::from_str(&stdout2).expect("pure JSON stdout compat");

    let mcp_rep = mcp_call_in_process(
        &session,
        "call_tool",
        json!({
            "name": "shitateya_color_transfer_lut",
            "arguments": {
                "source_path": src_path.to_string_lossy(),
                "reference_path": ref_path.to_string_lossy(),
                "output_path": mcp_img.to_string_lossy(),
                "method": "optimal_transport",
                "lut_grid_size": 33,
                "output_cube_lut_path": mcp_cube.to_string_lossy(),
                "lut_title": "Warm Match"
            }
        }),
    )
    .expect("mcp call_tool succeeds");

    let mcp_direct_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": mcp_direct_img.to_string_lossy(),
            "method": "optimal_transport",
            "lut_grid_size": 33,
            "output_cube_lut_path": mcp_direct_cube.to_string_lossy(),
            "lut_title": "Warm Match"
        }),
    )
    .expect("mcp direct call succeeds");

    let ipc_rep = call_ipc(ColorTransferLutInput {
        source_path: src_path.to_string_lossy().to_string(),
        reference_path: Some(ref_path.to_string_lossy().to_string()),
        apply_cube_lut_path: None,
        output_path: ipc_img.to_string_lossy().to_string(),
        method: Some("optimal_transport".to_string()),
        strength: None,
        preserve_luminance: None,
        max_gain: None,
        covariance_eps: None,
        lut_grid_size: Some(33),
        output_cube_lut_path: Some(ipc_cube.to_string_lossy().to_string()),
        lut_title: Some("Warm Match".to_string()),
        output_format: None,
        quality: None,
        speed: None,
        overwrite: None,
    })
    .expect("ipc succeeds");

    let expected_img_hash = read_file_bytes(&cli_img);
    let expected_cube_hash = read_file_bytes(&cli_cube);
    for (label, img_p, cube_p) in [
        ("compat", &compat_img, &compat_cube),
        ("mcp", &mcp_img, &mcp_cube),
        ("mcp_direct", &mcp_direct_img, &mcp_direct_cube),
        ("ipc", &ipc_img, &ipc_cube),
    ] {
        assert_eq!(
            read_file_bytes(img_p),
            expected_img_hash,
            "{label} PNG mismatch"
        );
        assert_eq!(
            read_file_bytes(cube_p),
            expected_cube_hash,
            "{label} .cube mismatch"
        );
    }

    let expected_rep = strip_nondeterministic(&cli_rep, false);
    assert_reports_equal(
        &strip_nondeterministic(&compat_rep, false),
        &expected_rep,
        "compat",
    );
    assert_reports_equal(
        &strip_nondeterministic(&mcp_rep, false),
        &expected_rep,
        "mcp",
    );
    assert_reports_equal(
        &strip_nondeterministic(&mcp_direct_rep, false),
        &expected_rep,
        "mcp_direct",
    );
    assert_reports_equal(
        &strip_nondeterministic(&ipc_rep, true),
        &expected_rep,
        "ipc",
    );

    // Apply .cube 3-way parity
    let a_cli = tmp.join("apply_cli.png");
    let a_mcp = tmp.join("apply_mcp.png");
    let a_ipc = tmp.join("apply_ipc.png");

    let (ac, ast, aer) = run_cli(&[
        "cli",
        "color-transfer",
        "--source",
        src_path.to_str().unwrap(),
        "--apply-cube",
        cli_cube.to_str().unwrap(),
        "--output",
        a_cli.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(ac, 0, "apply cli stderr: {aer}");
    let a_cli_rep: Value = serde_json::from_str(&ast).unwrap();

    let a_mcp_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "apply_cube_lut_path": cli_cube.to_string_lossy(),
            "output_path": a_mcp.to_string_lossy(),
        }),
    )
    .expect("apply mcp succeeds");

    let a_ipc_rep = call_ipc(ColorTransferLutInput {
        source_path: src_path.to_string_lossy().to_string(),
        reference_path: None,
        apply_cube_lut_path: Some(cli_cube.to_string_lossy().to_string()),
        output_path: a_ipc.to_string_lossy().to_string(),
        method: None,
        strength: None,
        preserve_luminance: None,
        max_gain: None,
        covariance_eps: None,
        lut_grid_size: None,
        output_cube_lut_path: None,
        lut_title: None,
        output_format: None,
        quality: None,
        speed: None,
        overwrite: None,
    })
    .expect("apply ipc succeeds");

    let expected_apply_hash = read_file_bytes(&a_cli);
    assert_eq!(read_file_bytes(&a_mcp), expected_apply_hash);
    assert_eq!(read_file_bytes(&a_ipc), expected_apply_hash);
    let expected_apply_rep = strip_nondeterministic(&a_cli_rep, false);
    assert_reports_equal(
        &strip_nondeterministic(&a_mcp_rep, false),
        &expected_apply_rep,
        "apply_mcp",
    );
    assert_reports_equal(
        &strip_nondeterministic(&a_ipc_rep, true),
        &expected_apply_rep,
        "apply_ipc",
    );

    // CLI exit codes: syntax error => 2, execution/validation error => 1
    let (syn_code, _, _) = run_cli(&["cli", "color-transfer", "--unknown-flag"]);
    assert_eq!(syn_code, 2);
    let (miss_code, _, _) = run_cli(&["cli", "color-transfer", "--source", "a.png"]);
    assert_eq!(miss_code, 2);
    let (exec_code, _, _) = run_cli(&[
        "cli",
        "color-transfer",
        "--source",
        tmp.join("missing.png").to_str().unwrap(),
        "--reference",
        ref_path.to_str().unwrap(),
        "--output",
        tmp.join("never.png").to_str().unwrap(),
    ]);
    assert_eq!(exec_code, 1);
    assert_eq!(count_temp_remnants(&tmp.path), 0);
}

#[test]
fn s2_delta_e_lut_reapply_params_and_multiformat() {
    let tmp = TempDir::new("s2");
    let src_img = make_cool_scene(64, 48);
    let ref_img = make_warm_reference(48, 36);
    let src_path = tmp.join("cool.png");
    let ref_path = tmp.join("warm.png");
    write_png(&src_path, &src_img);
    write_png(&ref_path, &ref_img);

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    // 1. Optimal transport & Reinhard diagonal reduce delta-E >= 50% and covariance distance
    let ot_out = tmp.join("ot.png");
    let ot_cube = tmp.join("ot33.cube");
    let raw_title = "Sunset\nWarm\t\"Look\"\x07";
    let ot_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": ot_out.to_string_lossy(),
            "method": "optimal_transport",
            "lut_grid_size": 33,
            "output_cube_lut_path": ot_cube.to_string_lossy(),
            "lut_title": raw_title,
        }),
    )
    .expect("optimal transport transfer");

    let de_before = ot_rep["delta_e_before"].as_f64().unwrap();
    let de_after = ot_rep["delta_e_after"].as_f64().unwrap();
    let de_pct = ot_rep["delta_e_reduction_pct"].as_f64().unwrap();
    assert!(
        de_after < de_before,
        "delta_e must drop: {de_before} -> {de_after}"
    );
    assert!(
        de_pct >= 50.0,
        "expected >= 50% delta_e drop, got {de_pct:.2}%"
    );
    assert!(
        ot_rep["cov_frobenius_after"].as_f64().unwrap()
            < ot_rep["cov_frobenius_before"].as_f64().unwrap(),
        "covariance Frobenius distance should decrease"
    );

    let rh_out = tmp.join("rh.png");
    let rh_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": rh_out.to_string_lossy(),
            "method": "reinhard_diagonal",
        }),
    )
    .expect("reinhard transfer");
    assert!(rh_rep["delta_e_reduction_pct"].as_f64().unwrap() >= 50.0);
    assert!(
        rh_rep["cov_frobenius_after"].as_f64().unwrap()
            < rh_rep["cov_frobenius_before"].as_f64().unwrap(),
        "reinhard covariance Frobenius distance should decrease"
    );

    let src_lab = mean_lab(&src_img);
    let ref_lab = mean_lab(&ref_img);
    let src_de = delta_e76(src_lab, ref_lab);
    let ot_dec = image::open(&ot_out).unwrap().to_rgba8();
    let rh_dec = image::open(&rh_out).unwrap().to_rgba8();
    assert!(
        delta_e76(mean_lab(&ot_dec), ref_lab) < src_de * 0.25,
        "decoded ot.png mean CIELAB must move strongly toward reference"
    );
    assert!(
        delta_e76(mean_lab(&rh_dec), ref_lab) < src_de * 0.25,
        "decoded rh.png mean CIELAB must move strongly toward reference"
    );

    // 2. Strict parse of 33^3 .cube, sanitized title match, tetrahedral re-apply accuracy & report
    let cube_bytes = fs::read(&ot_cube).unwrap();
    let cube_text = String::from_utf8(cube_bytes.clone()).unwrap();
    let parsed_cube = parse_cube_lut(&cube_text).expect("strict parse 33^3 .cube");
    assert_eq!(parsed_cube.grid_size, 33);
    assert_eq!(parsed_cube.entries.len(), 33 * 33 * 33);
    assert!(!parsed_cube.title.contains('\n') && !parsed_cube.title.contains('\x07'));
    assert_eq!(
        ot_rep["lut_title"].as_str(),
        Some(parsed_cube.title.as_str())
    );
    assert_eq!(ot_rep["lut_generated"], true);
    assert_eq!(ot_rep["lut_applied"], false);
    assert_eq!(ot_rep["lut_grid_size"], 33);
    assert_eq!(ot_rep["lut_bytes"], cube_bytes.len() as u64);

    let applied_out = tmp.join("ot_reapplied.png");
    let apply_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "apply_cube_lut_path": ot_cube.to_string_lossy(),
            "output_path": applied_out.to_string_lossy(),
        }),
    )
    .expect("re-apply 33^3 .cube");
    assert_eq!(apply_rep["operation"], "apply_cube_lut");
    assert_eq!(apply_rep["lut_applied"], true);
    assert_eq!(apply_rep["lut_generated"], false);
    assert_eq!(apply_rep["lut_grid_size"], 33);
    assert_eq!(apply_rep["lut_bytes"], cube_bytes.len() as u64);
    assert_eq!(
        apply_rep["lut_title"].as_str(),
        Some(parsed_cube.title.as_str())
    );
    assert_eq!(apply_rep["preserve_luminance"], false);
    for null_key in [
        "reference_format",
        "method",
        "max_gain",
        "covariance_eps",
        "valid_ref_pixels",
        "delta_e_before",
        "delta_e_after",
        "delta_e_reduction_pct",
        "cov_frobenius_before",
        "cov_frobenius_after",
    ] {
        assert!(
            apply_rep[null_key].is_null(),
            "expected {null_key} == null in apply_cube_lut mode, got {}",
            apply_rep[null_key]
        );
    }

    let direct_img = image::open(&ot_out).unwrap().to_rgba8();
    let reapplied_img = image::open(&applied_out).unwrap().to_rgba8();
    let (mean_diff, max_diff) = compare_visible_rgb(&direct_img, &reapplied_img);
    assert!(
        mean_diff <= 2.0 && max_diff <= 16,
        "33^3 .cube reapply drift too high: mean={mean_diff:.3}, max={max_diff}"
    );

    // 17^3 .cube distillation & reapply
    let cube17_path = tmp.join("ot17.cube");
    let out17_path = tmp.join("ot17.png");
    mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": out17_path.to_string_lossy(),
            "lut_grid_size": 17,
            "output_cube_lut_path": cube17_path.to_string_lossy(),
        }),
    )
    .expect("17^3 cube distillation");
    let parsed17 = parse_cube_lut(&fs::read_to_string(&cube17_path).unwrap()).unwrap();
    assert_eq!(parsed17.grid_size, 17);
    assert_eq!(parsed17.entries.len(), 17 * 17 * 17);
    let applied17_path = tmp.join("ot17_reapplied.png");
    let apply17_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "apply_cube_lut_path": cube17_path.to_string_lossy(),
            "output_path": applied17_path.to_string_lossy(),
        }),
    )
    .expect("17^3 cube reapply");
    assert_eq!(apply17_rep["lut_grid_size"], 17);
    assert_eq!(apply17_rep["lut_applied"], true);
    let (mean17, max17) = compare_visible_rgb(
        &image::open(&out17_path).unwrap().to_rgba8(),
        &image::open(&applied17_path).unwrap().to_rgba8(),
    );
    assert!(
        mean17 <= 4.0 && max17 <= 32,
        "17^3 .cube reapply drift too high: mean={mean17:.3}, max={max17}"
    );

    // 3. preserve_luminance, strength == 0.0 (identity .cube), max_gain (1 vs 16), covariance_eps
    let pl_out = tmp.join("preserve_luma.png");
    let pl_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": pl_out.to_string_lossy(),
            "preserve_luminance": true,
        }),
    )
    .expect("preserve_luminance transfer");
    let pl_lab = mean_lab(&image::open(&pl_out).unwrap().to_rgba8());
    let ot_l = mean_lab(&direct_img)[0];
    assert!(
        (pl_lab[0] - src_lab[0]).abs() + 0.5 < (ot_l - src_lab[0]).abs()
            || (pl_lab[0] - src_lab[0]).abs() <= 1.0,
        "preserve_luminance must hold L*: src={:.2}, pl={:.2}, ot={ot_l:.2}",
        src_lab[0],
        pl_lab[0]
    );
    assert!(
        chroma_dist(pl_lab, ref_lab) < chroma_dist(src_lab, ref_lab) * 0.25,
        "preserve_luminance must still shift (a*, b*) strongly toward reference"
    );
    assert!(pl_rep["mean_abs_delta_rgb"].as_f64().unwrap() > 1.0);

    // strength == 0.0 writes identity .cube and keeps visible pixels bit-exact
    let z_out = tmp.join("zero.png");
    let z_cube = tmp.join("identity.cube");
    let z_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": z_out.to_string_lossy(),
            "strength": 0.0,
            "lut_grid_size": 5,
            "output_cube_lut_path": z_cube.to_string_lossy(),
        }),
    )
    .expect("strength 0.0 transfer");
    assert_eq!(z_rep["mean_abs_delta_rgb"], 0.0);
    assert_eq!(image::open(&z_out).unwrap().to_rgba8(), src_img);
    let id_lut = parse_cube_lut(&fs::read_to_string(&z_cube).unwrap()).unwrap();
    for (idx, entry) in id_lut.entries.iter().enumerate() {
        let r = (idx % 5) as f64 / 4.0;
        let g = ((idx / 5) % 5) as f64 / 4.0;
        let b = (idx / 25) as f64 / 4.0;
        assert!(
            (entry[0] - r).abs() <= 1e-5
                && (entry[1] - g).abs() <= 1e-5
                && (entry[2] - b).abs() <= 1e-5,
            "identity cube mismatch at {idx}: got {entry:?} vs [{r}, {g}, {b}]"
        );
    }

    // max_gain: 1.0 vs 16.0 on low-variance source + high-variance reference
    let lv_src = tmp.join("low_var.png");
    let hv_ref = tmp.join("high_var.png");
    write_png(&lv_src, &make_low_variance_source(32, 32));
    write_png(&hv_ref, &make_high_variance_ref(32, 32));
    let g1_out = tmp.join("g1.png");
    let g16_out = tmp.join("g16.png");
    let g1_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": lv_src.to_string_lossy(),
            "reference_path": hv_ref.to_string_lossy(),
            "output_path": g1_out.to_string_lossy(),
            "max_gain": 1.0,
        }),
    )
    .expect("max_gain 1.0");
    let g16_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": lv_src.to_string_lossy(),
            "reference_path": hv_ref.to_string_lossy(),
            "output_path": g16_out.to_string_lossy(),
            "max_gain": 16.0,
        }),
    )
    .expect("max_gain 16.0");
    assert!(
        g16_rep["cov_frobenius_after"].as_f64().unwrap()
            < g1_rep["cov_frobenius_after"].as_f64().unwrap(),
        "max_gain 16.0 should match high-variance cov closer than max_gain 1.0: {} vs {}",
        g16_rep["cov_frobenius_after"],
        g1_rep["cov_frobenius_after"]
    );
    assert!(
        (g16_rep["mean_abs_delta_rgb"].as_f64().unwrap()
            - g1_rep["mean_abs_delta_rgb"].as_f64().unwrap())
        .abs()
            > 1.0
    );

    // covariance_eps: 1e-4 vs 100.0 produces distinct output and .cube
    let eps_lo_cube = tmp.join("eps_lo.cube");
    let eps_hi_cube = tmp.join("eps_hi.cube");
    mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": tmp.join("eps_lo.png").to_string_lossy(),
            "covariance_eps": 1e-4,
            "lut_grid_size": 9,
            "output_cube_lut_path": eps_lo_cube.to_string_lossy(),
        }),
    )
    .expect("eps 1e-4");
    mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_path.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": tmp.join("eps_hi.png").to_string_lossy(),
            "covariance_eps": 100.0,
            "lut_grid_size": 9,
            "output_cube_lut_path": eps_hi_cube.to_string_lossy(),
        }),
    )
    .expect("eps 100.0");
    assert_ne!(
        read_file_bytes(&eps_lo_cube),
        read_file_bytes(&eps_hi_cube),
        "covariance_eps must measurably affect output"
    );

    // Transfer mode strength == 0.0 also normalizes alpha==0 hidden RGB to [0,0,0,0]
    let z_alpha_src = tmp.join("z_alpha_src.png");
    let z_alpha_out = tmp.join("z_alpha_out.png");
    let z_alpha_img = make_alpha_test_image(24, 18, [255, 0, 128]);
    write_png(&z_alpha_src, &z_alpha_img);
    let z_alpha_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": z_alpha_src.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": z_alpha_out.to_string_lossy(),
            "strength": 0.0,
        }),
    )
    .expect("transfer strength 0.0 on alpha image");
    assert_eq!(z_alpha_rep["mean_abs_delta_rgb"], 0.0);
    let z_alpha_dec = image::open(&z_alpha_out).unwrap().to_rgba8();
    for (inp, out) in z_alpha_img.pixels().zip(z_alpha_dec.pixels()) {
        assert_eq!(out[3], inp[3]);
        if inp[3] == 0 {
            assert_eq!(out.0, [0, 0, 0, 0]);
        } else {
            assert_eq!(out.0, inp.0);
        }
    }

    // 4. Multi-format roundtrip & real decoded alpha verification
    let alpha_red = RgbaImage::from_fn(24, 24, |x, _| {
        if x < 12 {
            Rgba([255, 0, 0, 0])
        } else {
            Rgba([60, 120, 200, 255])
        }
    });
    let in_jpg = tmp.join("in.jpg");
    let in_webp = tmp.join("in.webp");
    let in_avif = tmp.join("in.avif");
    let in_alpha_png = tmp.join("in_alpha.png");
    write_jpeg(&in_jpg, &src_img);
    write_webp_lossless(&in_webp, &alpha_red);
    write_avif(&in_avif, &alpha_red);
    write_png(&in_alpha_png, &alpha_red);

    // JPEG output flattens transparent red onto white (alpha_preserved == false)
    let out_jpg = tmp.join("out.jpg");
    let jpg_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": in_alpha_png.to_string_lossy(),
            "reference_path": in_jpg.to_string_lossy(),
            "output_path": out_jpg.to_string_lossy(),
            "output_format": "jpeg",
            "quality": 92,
        }),
    )
    .expect("jpeg output");
    assert_eq!(jpg_rep["alpha_preserved"], false);
    assert_eq!(
        image::guess_format(&fs::read(&out_jpg).unwrap()).unwrap(),
        ImageFormat::Jpeg
    );
    let jpg_dec = image::open(&out_jpg).unwrap().to_rgba8();
    let p0 = jpg_dec.get_pixel(2, 12);
    assert!(
        p0[0] > 235 && p0[1] > 235 && p0[2] > 235,
        "expected white matte, got {p0:?}"
    );

    // WebP lossless output preserves exact alpha
    let out_webp = tmp.join("out.webp");
    let webp_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": in_webp.to_string_lossy(),
            "reference_path": ref_path.to_string_lossy(),
            "output_path": out_webp.to_string_lossy(),
        }),
    )
    .expect("webp output");
    assert_eq!(webp_rep["alpha_preserved"], true);
    let webp_bytes = fs::read(&out_webp).unwrap();
    assert_eq!(image::guess_format(&webp_bytes).unwrap(), ImageFormat::WebP);
    let webp_dec = image::load_from_memory(&webp_bytes).unwrap().to_rgba8();
    for (pa, pb) in webp_dec.pixels().zip(alpha_red.pixels()) {
        assert_eq!(pa[3], pb[3], "lossless WebP alpha must be bit-exact");
    }

    // AVIF input & output preserves alpha within lossy tolerance
    let out_avif = tmp.join("out.avif");
    let avif_rep = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": in_avif.to_string_lossy(),
            "reference_path": in_avif.to_string_lossy(),
            "output_path": out_avif.to_string_lossy(),
            "speed": 8,
            "quality": 85,
        }),
    )
    .expect("avif output");
    assert_eq!(avif_rep["alpha_preserved"], true);
    let avif_bytes = fs::read(&out_avif).unwrap();
    assert!(is_avif_bytes(&avif_bytes));
    let avif_dec = decode_avif_bytes(&avif_bytes).expect("decode output avif");
    assert_eq!(avif_dec.dimensions(), (24, 24));
    let transparent_a = avif_dec.get_pixel(2, 12)[3];
    let opaque_a = avif_dec.get_pixel(20, 12)[3];
    assert!(
        transparent_a <= 8 && opaque_a >= 247,
        "AVIF alpha out of tolerance: transparent={transparent_a}, opaque={opaque_a}"
    );
    assert_eq!(count_temp_remnants(&tmp.path), 0);
}

#[test]
fn s3_straight_alpha_isolation_and_zero_normalization() {
    let tmp = TempDir::new("s3");
    let src_img = make_alpha_test_image(24, 18, [255, 0, 128]);
    let ref_a = make_alpha_test_image(24, 18, [0, 255, 0]);
    let ref_b = make_alpha_test_image(24, 18, [255, 255, 0]);
    let src_p = tmp.join("src_a.png");
    let ref_a_p = tmp.join("ref_a.png");
    let ref_b_p = tmp.join("ref_b.png");
    write_png(&src_p, &src_img);
    write_png(&ref_a_p, &ref_a);
    write_png(&ref_b_p, &ref_b);

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    let out_a = tmp.join("out_a.png");
    let cube_a = tmp.join("out_a.cube");
    let out_b = tmp.join("out_b.png");
    let cube_b = tmp.join("out_b.cube");

    let rep_a = mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_p.to_string_lossy(),
            "reference_path": ref_a_p.to_string_lossy(),
            "output_path": out_a.to_string_lossy(),
            "lut_grid_size": 17,
            "output_cube_lut_path": cube_a.to_string_lossy(),
        }),
    )
    .expect("alpha transfer a");
    mcp_call_in_process(
        &session,
        "shitateya_color_transfer_lut",
        json!({
            "source_path": src_p.to_string_lossy(),
            "reference_path": ref_b_p.to_string_lossy(),
            "output_path": out_b.to_string_lossy(),
            "lut_grid_size": 17,
            "output_cube_lut_path": cube_b.to_string_lossy(),
        }),
    )
    .expect("alpha transfer b");

    // Reference hidden RGB in alpha==0 must NOT affect output PNG or .cube at all
    assert_eq!(read_file_bytes(&out_a), read_file_bytes(&out_b));
    assert_eq!(read_file_bytes(&cube_a), read_file_bytes(&cube_b));

    assert_eq!(rep_a["alpha_preserved"], true);
    // 24x18: 8*18 transparent, 8*18 semi-transparent, 8*18 opaque
    assert_eq!(rep_a["valid_src_pixels"], 16 * 18);
    assert_eq!(rep_a["transparent_pixels"], 16 * 18);

    let dec_a = image::open(&out_a).unwrap().to_rgba8();
    for (inp, out) in src_img.pixels().zip(dec_a.pixels()) {
        assert_eq!(out[3], inp[3], "alpha must be bit-exact");
        if inp[3] == 0 {
            assert_eq!(out.0, [0, 0, 0, 0], "alpha==0 must normalize to [0,0,0,0]");
        }
    }

    // Apply .cube mode (including strength == 0.0) also preserves alpha and normalizes alpha==0
    for strength in [1.0, 0.0] {
        let out_ap = tmp.join(&format!("apply_alpha_{strength}.png"));
        let rep = mcp_call_in_process(
            &session,
            "shitateya_color_transfer_lut",
            json!({
                "source_path": src_p.to_string_lossy(),
                "apply_cube_lut_path": cube_a.to_string_lossy(),
                "output_path": out_ap.to_string_lossy(),
                "strength": strength,
            }),
        )
        .expect("apply cube alpha");
        assert_eq!(rep["alpha_preserved"], true);
        let dec = image::open(&out_ap).unwrap().to_rgba8();
        for (inp, out) in src_img.pixels().zip(dec.pixels()) {
            assert_eq!(out[3], inp[3]);
            if inp[3] == 0 {
                assert_eq!(out.0, [0, 0, 0, 0]);
            } else if strength == 0.0 {
                assert_eq!(out.0, inp.0);
            }
        }
    }
    assert_eq!(count_temp_remnants(&tmp.path), 0);
}

#[test]
fn s4_invalid_inputs_security_guards_and_zero_remnants() {
    let tmp = TempDir::new("s4");
    let src_img = make_cool_scene(16, 16);
    let ref_img = make_warm_reference(16, 16);
    let valid_src = tmp.join("src.png");
    let valid_ref = tmp.join("ref.png");
    write_png(&valid_src, &src_img);
    write_png(&valid_ref, &ref_img);

    let all_trans = RgbaImage::from_pixel(8, 8, Rgba([100, 100, 100, 0]));
    let all_trans_p = tmp.join("all_trans.png");
    write_png(&all_trans_p, &all_trans);

    let existing_out = tmp.join("existing.png");
    write_png(&existing_out, &ref_img);
    let existing_out_hash = read_file_bytes(&existing_out);

    let existing_cube = tmp.join("existing.cube");
    let valid_cube_body =
        "TITLE \"Valid\"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
    fs::write(&existing_cube, valid_cube_body).unwrap();
    let existing_cube_hash = read_file_bytes(&existing_cube);

    // Prepare disguised / mismatched / corrupt / budget-exceeding files
    let svg_p = tmp.join("fake.png");
    fs::write(&svg_p, "<svg xmlns='http://www.w3.org/2000/svg'></svg>").unwrap();
    let jpg_as_png = tmp.join("jpg_as_png.png");
    write_jpeg(&jpg_as_png, &src_img);
    let png_as_jpg = tmp.join("png_as_jpg.jpg");
    write_png(&png_as_jpg, &src_img);
    let png_as_webp = tmp.join("png_as_webp.webp");
    write_png(&png_as_webp, &src_img);
    let png_as_avif = tmp.join("png_as_avif.avif");
    write_png(&png_as_avif, &src_img);
    let corrupt_png = tmp.join("corrupt.png");
    fs::write(&corrupt_png, [137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2]).unwrap();
    let corrupt_avif = tmp.join("corrupt.avif");
    fs::write(&corrupt_avif, b"not an avif file at all").unwrap();
    let huge_png = tmp.join("huge.png");
    fs::write(&huge_png, make_minimal_png_with_header_dims(5000, 5000)).unwrap();
    let txt_p = tmp.join("bad.txt");
    fs::write(&txt_p, "hello").unwrap();
    let sub_dir = tmp.join("subdir");
    fs::create_dir(&sub_dir).unwrap();

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    let assert_rejected = |label: &str, args: Value| {
        let res = mcp_call_in_process(&session, "shitateya_color_transfer_lut", args);
        assert!(res.is_err(), "expected rejection for {label}, got {res:?}");
    };

    // 1. Invalid image inputs (including all-transparent at strength==0.0)
    for (label, bad_in) in [
        ("missing", tmp.join("nope.png")),
        ("empty", PathBuf::from("")),
        ("whitespace", PathBuf::from("   ")),
        (
            "traversal",
            PathBuf::from(format!("{}/../src.png", tmp.path.display())),
        ),
        ("dir", sub_dir.clone()),
        ("ext", txt_p.clone()),
        ("svg", svg_p),
        ("jpg_as_png", jpg_as_png),
        ("png_as_jpg", png_as_jpg),
        ("png_as_webp", png_as_webp),
        ("png_as_avif", png_as_avif),
        ("corrupt_png", corrupt_png),
        ("corrupt_avif", corrupt_avif),
        ("huge_png", huge_png),
    ] {
        assert_rejected(
            &format!("src:{label}"),
            json!({
                "source_path": bad_in.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "overwrite": true,
            }),
        );
    }

    assert_rejected(
        "all_trans_src_strength_0",
        json!({
            "source_path": all_trans_p.to_string_lossy(),
            "reference_path": valid_ref.to_string_lossy(),
            "output_path": existing_out.to_string_lossy(),
            "strength": 0.0,
            "overwrite": true,
        }),
    );
    assert_rejected(
        "all_trans_ref_strength_0",
        json!({
            "source_path": valid_src.to_string_lossy(),
            "reference_path": all_trans_p.to_string_lossy(),
            "output_path": existing_out.to_string_lossy(),
            "strength": 0.0,
            "overwrite": true,
        }),
    );

    // 2. Invalid .cube inputs
    let bad_cubes: &[(&str, Vec<u8>)] = &[
        ("non_utf8", vec![0xff, 0xfe, 0xfd]),
        ("lut_1d", b"LUT_1D_SIZE 2\n0 0 0\n1 1 1\n".to_vec()),
        ("ctrl_char", b"TITLE \"A\x07B\"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec()),
        ("u2028", "TITLE \"A\u{2028}B\"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".as_bytes().to_vec()),
        ("unknown_kw", b"UNKNOWN_KEY 1\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec()),
        ("hdr_after_data", b"LUT_3D_SIZE 2\n0 0 0\nTITLE \"Late\"\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec()),
        ("too_few", b"LUT_3D_SIZE 2\n0 0 0\n1 1 1\n".to_vec()),
        ("too_many", b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n0 0 0\n".to_vec()),
        ("out_of_range", b"LUT_3D_SIZE 2\n-0.1 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec()),
        ("rev_domain", b"LUT_3D_SIZE 2\nDOMAIN_MIN 1 0 0\nDOMAIN_MAX 0 1 1\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec()),
        ("dup_hdr", b"LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n".to_vec()),
    ];
    for (label, data) in bad_cubes {
        let p = tmp.join(&format!("bad_{label}.cube"));
        fs::write(&p, data).unwrap();
        assert_rejected(
            &format!("cube:{label}"),
            json!({
                "source_path": valid_src.to_string_lossy(),
                "apply_cube_lut_path": p.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "overwrite": true,
            }),
        );
    }

    // Oversized .cube (> MAX_CUBE_LUT_TEXT_BYTES) via sparse file length check
    let oversized_cube = tmp.join("oversized.cube");
    {
        let f = File::create(&oversized_cube).unwrap();
        f.set_len((MAX_CUBE_LUT_TEXT_BYTES as u64) + 1).unwrap();
    }
    assert_rejected(
        "cube:oversized_32mib",
        json!({
            "source_path": valid_src.to_string_lossy(),
            "apply_cube_lut_path": oversized_cube.to_string_lossy(),
            "output_path": existing_out.to_string_lossy(),
            "overwrite": true,
        }),
    );

    // 3. Output path guards, symlinks, hardlinks, overwrite protection
    assert_rejected(
        "overwrite_false_img",
        json!({
            "source_path": valid_src.to_string_lossy(),
            "reference_path": valid_ref.to_string_lossy(),
            "output_path": existing_out.to_string_lossy(),
            "overwrite": false,
        }),
    );
    assert_rejected(
        "overwrite_false_cube",
        json!({
            "source_path": valid_src.to_string_lossy(),
            "reference_path": valid_ref.to_string_lossy(),
            "output_path": tmp.join("fresh.png").to_string_lossy(),
            "output_cube_lut_path": existing_cube.to_string_lossy(),
            "overwrite": false,
        }),
    );
    assert_rejected(
        "format_ext_mismatch",
        json!({
            "source_path": valid_src.to_string_lossy(),
            "reference_path": valid_ref.to_string_lossy(),
            "output_path": tmp.join("mismatch.png").to_string_lossy(),
            "output_format": "jpeg",
        }),
    );
    assert_rejected(
        "same_source_output",
        json!({
            "source_path": valid_src.to_string_lossy(),
            "reference_path": valid_ref.to_string_lossy(),
            "output_path": valid_src.to_string_lossy(),
            "overwrite": true,
        }),
    );
    assert_rejected(
        "same_cube_output_ext_dir",
        json!({
            "source_path": valid_src.to_string_lossy(),
            "reference_path": valid_ref.to_string_lossy(),
            "output_path": tmp.join("ok.png").to_string_lossy(),
            "output_cube_lut_path": tmp.join("wrong.txt").to_string_lossy(),
        }),
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let sym_in = tmp.join("sym_in.png");
        let sym_out = tmp.join("sym_out.png");
        let dangling_out = tmp.join("dangling.png");
        let sym_cube = tmp.join("sym_out.cube");
        let hard_out = tmp.join("hard_out.png");
        symlink(&valid_src, &sym_in).unwrap();
        symlink(&existing_out, &sym_out).unwrap();
        symlink(tmp.join("nonexistent_target.png"), &dangling_out).unwrap();
        symlink(&existing_cube, &sym_cube).unwrap();
        fs::hard_link(&valid_src, &hard_out).unwrap();

        assert_rejected(
            "symlink_in",
            json!({
                "source_path": sym_in.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": tmp.join("s_out.png").to_string_lossy(),
            }),
        );
        assert_rejected(
            "symlink_out",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": sym_out.to_string_lossy(),
                "overwrite": true,
            }),
        );
        assert_rejected(
            "dangling_symlink_out",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": dangling_out.to_string_lossy(),
                "overwrite": true,
            }),
        );
        assert_rejected(
            "symlink_cube_out",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": tmp.join("ok2.png").to_string_lossy(),
                "output_cube_lut_path": sym_cube.to_string_lossy(),
                "overwrite": true,
            }),
        );
        assert_rejected(
            "hardlink_same_identity",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": hard_out.to_string_lossy(),
                "overwrite": true,
            }),
        );
    }

    // 4. Mode & parameter validation (including unknown key, conflicts, bounds)
    for (label, args) in [
        (
            "unknown_key",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "bogus": 123,
                "overwrite": true,
            }),
        ),
        (
            "both_modes",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "apply_cube_lut_path": existing_cube.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "overwrite": true,
            }),
        ),
        (
            "neither_mode",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "overwrite": true,
            }),
        ),
        (
            "apply_with_method",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "apply_cube_lut_path": existing_cube.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "method": "optimal_transport",
                "overwrite": true,
            }),
        ),
        (
            "lut_grid_without_output_cube",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "lut_grid_size": 33,
                "overwrite": true,
            }),
        ),
        (
            "lut_title_without_output_cube",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "lut_title": "Orphan",
                "overwrite": true,
            }),
        ),
        (
            "bad_method",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "method": "magic_lut",
                "overwrite": true,
            }),
        ),
        (
            "bad_strength",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "strength": 1.5,
                "overwrite": true,
            }),
        ),
        (
            "bad_max_gain_low",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "max_gain": 0.5,
                "strength": 0.0,
                "overwrite": true,
            }),
        ),
        (
            "bad_cov_eps",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "covariance_eps": 0.0,
                "overwrite": true,
            }),
        ),
        (
            "bad_grid_1",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "output_cube_lut_path": existing_cube.to_string_lossy(),
                "lut_grid_size": 1,
                "overwrite": true,
            }),
        ),
        (
            "bad_grid_66",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "output_cube_lut_path": existing_cube.to_string_lossy(),
                "lut_grid_size": 66,
                "overwrite": true,
            }),
        ),
        (
            "bad_quality",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "quality": 101,
                "overwrite": true,
            }),
        ),
        (
            "bad_speed",
            json!({
                "source_path": valid_src.to_string_lossy(),
                "reference_path": valid_ref.to_string_lossy(),
                "output_path": existing_out.to_string_lossy(),
                "speed": 0,
                "overwrite": true,
            }),
        ),
    ] {
        assert_rejected(label, args);
    }

    // 5. CLI & Tauri IPC rejections (including non-finite NaN / Infinity)
    for (flag, val) in [
        ("--strength", "NaN"),
        ("--max-gain", "inf"),
        ("--covariance-eps", "-inf"),
    ] {
        let (code, _, _) = run_cli(&[
            "cli",
            "color-transfer",
            "--source",
            valid_src.to_str().unwrap(),
            "--reference",
            valid_ref.to_str().unwrap(),
            "--output",
            existing_out.to_str().unwrap(),
            flag,
            val,
            "--overwrite",
        ]);
        assert_eq!(code, 2, "CLI must reject non-finite {flag}={val}");
    }
    let (cli_trav_code, _, _) = run_cli(&[
        "cli",
        "color-transfer",
        "--source",
        &format!("{}/../src.png", tmp.path.display()),
        "--reference",
        valid_ref.to_str().unwrap(),
        "--output",
        existing_out.to_str().unwrap(),
        "--overwrite",
    ]);
    assert_eq!(cli_trav_code, 1, "CLI must reject traversal");
    let (cli_no_ov_code, _, _) = run_cli(&[
        "cli",
        "color-transfer",
        "--source",
        valid_src.to_str().unwrap(),
        "--reference",
        valid_ref.to_str().unwrap(),
        "--output",
        existing_out.to_str().unwrap(),
    ]);
    assert_eq!(cli_no_ov_code, 1, "CLI must reject overwrite without flag");

    for (label, bad_input) in [
        (
            "ipc_nan_strength",
            ColorTransferLutInput {
                source_path: valid_src.to_string_lossy().to_string(),
                reference_path: Some(valid_ref.to_string_lossy().to_string()),
                apply_cube_lut_path: None,
                output_path: existing_out.to_string_lossy().to_string(),
                method: None,
                strength: Some(f64::NAN),
                preserve_luminance: None,
                max_gain: None,
                covariance_eps: None,
                lut_grid_size: None,
                output_cube_lut_path: Some(existing_cube.to_string_lossy().to_string()),
                lut_title: None,
                output_format: None,
                quality: None,
                speed: None,
                overwrite: Some(true),
            },
        ),
        (
            "ipc_inf_max_gain",
            ColorTransferLutInput {
                source_path: valid_src.to_string_lossy().to_string(),
                reference_path: Some(valid_ref.to_string_lossy().to_string()),
                apply_cube_lut_path: None,
                output_path: existing_out.to_string_lossy().to_string(),
                method: None,
                strength: None,
                preserve_luminance: None,
                max_gain: Some(f64::INFINITY),
                covariance_eps: None,
                lut_grid_size: None,
                output_cube_lut_path: Some(existing_cube.to_string_lossy().to_string()),
                lut_title: None,
                output_format: None,
                quality: None,
                speed: None,
                overwrite: Some(true),
            },
        ),
        (
            "ipc_traversal",
            ColorTransferLutInput {
                source_path: format!("{}/../src.png", tmp.path.display()),
                reference_path: Some(valid_ref.to_string_lossy().to_string()),
                apply_cube_lut_path: None,
                output_path: existing_out.to_string_lossy().to_string(),
                method: None,
                strength: None,
                preserve_luminance: None,
                max_gain: None,
                covariance_eps: None,
                lut_grid_size: None,
                output_cube_lut_path: None,
                lut_title: None,
                output_format: None,
                quality: None,
                speed: None,
                overwrite: Some(true),
            },
        ),
    ] {
        assert!(
            call_ipc(bad_input).is_err(),
            "expected IPC rejection for {label}"
        );
    }

    // 6. Existing output image & .cube files untouched and zero temp remnants
    assert_eq!(read_file_bytes(&existing_out), existing_out_hash);
    assert_eq!(read_file_bytes(&existing_cube), existing_cube_hash);
    assert_eq!(count_temp_remnants(&tmp.path), 0);
}
