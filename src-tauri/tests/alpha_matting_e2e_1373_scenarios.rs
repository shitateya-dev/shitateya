//! End-to-end scenario tests for Issue #1373:
//! Pure-Rust color-guided alpha matting & foreground boundary decontamination
//! across Bridge, CLI (`shitateya [cli] alpha-matting`), MCP (`photo_alpha_matting`,
//! catalog 150 / full 153 / `--toolset photo` 29), Tauri IPC (`photo_alpha_matting`),
//! and repeat runs.
//!
//! Reference scenario: `docs/system/scenarios/alpha-matting-e2e-1373.md`

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::codecs::webp::WebPEncoder;
use image::{ExtendedColorType, GrayImage, ImageEncoder, Luma, Rgb, RgbImage, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::{
    execute_alpha_matting_image_file, AlphaMattingImageRequest, ShitateyaApp,
};
use shitateya_core::features::agent_bridge::domain::{default_mcp_tools, McpToolExposureConfig};
use shitateya_core::shared::image_io::encode_avif_rgba8;
use shitateya_lib::commands::alpha_matting::photo_alpha_matting;
use shitateya_lib::contracts::AlphaMattingImageInput;
use shitateya_lib::headless::McpSession;

static TEMP_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(prefix: &str) -> Self {
        let seq = TEMP_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "shitateya-matte-e2e-1373-{prefix}-{}-{seq}",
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

fn count_matte_tmp(dir: &Path) -> usize {
    fs::read_dir(dir)
        .expect("read dir for remnant check")
        .filter_map(Result::ok)
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .contains(".shitateya-matte-")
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
    let resp: Value = session
        .handle_line(&serde_json::to_string(&line).unwrap())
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

fn call_ipc(input: AlphaMattingImageInput) -> Result<Value, String> {
    tauri::async_runtime::block_on(photo_alpha_matting(input))
        .map(|dto| serde_json::to_value(dto).expect("serialize DTO"))
        .map_err(|err| format!("{err:?}"))
}

fn ipc_dto_to_snake(dto: &Value) -> Value {
    json!({
        "output_path": dto["outputPath"],
        "output_matte_path": dto["outputMattePath"],
        "width": dto["width"],
        "height": dto["height"],
        "input_format": dto["inputFormat"],
        "trimap_format": dto["trimapFormat"],
        "output_format": dto["outputFormat"],
        "radius": dto["radius"],
        "epsilon": dto["epsilon"],
        "iterations": dto["iterations"],
        "edge_shift": dto["edgeShift"],
        "feather_radius": dto["featherRadius"],
        "contrast_boost": dto["contrastBoost"],
        "decontaminate_strength": dto["decontaminateStrength"],
        "foreground_pixels": dto["foregroundPixels"],
        "background_pixels": dto["backgroundPixels"],
        "unknown_pixels": dto["unknownPixels"],
        "semi_transparent_pixels": dto["semiTransparentPixels"],
        "decontaminated_pixels": dto["decontaminatedPixels"],
        "transparent_normalized_pixels": dto["transparentNormalizedPixels"],
        "mean_unknown_alpha": dto["meanUnknownAlpha"],
        "spill_green_mean_after": dto["spillGreenMeanAfter"],
        "spill_blue_mean_after": dto["spillBlueMeanAfter"],
        "output_bytes": dto["outputBytes"],
        "matte_bytes": dto["matteBytes"],
        "elapsed_ms": dto["elapsedMs"],
    })
}

fn strip_volatile(v: &Value) -> Value {
    let mut obj = v.as_object().expect("report object").clone();
    obj.remove("output_path");
    obj.remove("output_matte_path");
    obj.remove("elapsed_ms");
    Value::Object(obj)
}

fn assert_no_neg_zero_or_non_finite(v: &Value, path: &str) {
    match v {
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                assert!(f.is_finite(), "non-finite float at {path}: {f}");
                if f == 0.0 {
                    assert!(
                        !f.is_sign_negative(),
                        "negative zero float found at {path}: {f}"
                    );
                }
            }
        }
        Value::Object(map) => {
            for (k, val) in map {
                assert_no_neg_zero_or_non_finite(val, &format!("{path}.{k}"));
            }
        }
        Value::Array(arr) => {
            for (idx, val) in arr.iter().enumerate() {
                assert_no_neg_zero_or_non_finite(val, &format!("{path}[{idx}]"));
            }
        }
        _ => {}
    }
}

fn write_rgba_png(path: &Path, img: &RgbaImage) {
    let mut buf = Vec::new();
    PngEncoder::new(&mut buf)
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::Rgba8,
        )
        .expect("encode rgba png");
    fs::write(path, buf).expect("write png");
}

fn write_l8_png(path: &Path, img: &GrayImage) {
    let mut buf = Vec::new();
    PngEncoder::new(&mut buf)
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::L8,
        )
        .expect("encode l8 png");
    fs::write(path, buf).expect("write l8 png");
}

fn write_jpeg(path: &Path, img: &RgbImage, quality: u8) {
    let mut buf = Vec::new();
    JpegEncoder::new_with_quality(&mut buf, quality)
        .encode_image(img)
        .expect("encode jpeg");
    fs::write(path, buf).expect("write jpeg");
}

fn write_lossless_webp(path: &Path, img: &RgbaImage) {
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

fn write_avif(path: &Path, img: &RgbaImage, quality: u8, speed: u8) {
    let bytes = encode_avif_rgba8(img.width(), img.height(), img.as_raw(), quality, speed)
        .expect("encode avif");
    fs::write(path, bytes).expect("write avif");
}

/// Builds a synthetic studio composite: red-orange warm subject `[220, 75, 45]`
/// over a solid chroma background `bg_rgb` (e.g., green `[20, 220, 40]` or blue `[20, 60, 235]`),
/// with a smooth feathered boundary band in the unknown region of the trimap.
fn build_chroma_composite_and_trimap(
    width: u32,
    height: u32,
    fg_rgb: [u8; 3],
    bg_rgb: [u8; 3],
) -> (RgbaImage, GrayImage) {
    let mut img = RgbaImage::new(width, height);
    let mut trimap = GrayImage::new(width, height);

    let cx = width as f64 * 0.5;
    let cy = height as f64 * 0.5;
    let r_inner = width.min(height) as f64 * 0.22;
    let r_outer = width.min(height) as f64 * 0.36;

    for y in 0..height {
        for x in 0..width {
            let dx = x as f64 - cx;
            let dy = y as f64 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let (alpha_f, label) = if dist <= r_inner {
                (1.0, 255_u8)
            } else if dist >= r_outer {
                (0.0, 0_u8)
            } else {
                let t = 1.0 - (dist - r_inner) / (r_outer - r_inner);
                (t.clamp(0.0, 1.0), 128_u8)
            };
            let inv = 1.0 - alpha_f;
            let r = (f64::from(fg_rgb[0]) * alpha_f + f64::from(bg_rgb[0]) * inv)
                .round()
                .clamp(0.0, 255.0) as u8;
            let g = (f64::from(fg_rgb[1]) * alpha_f + f64::from(bg_rgb[1]) * inv)
                .round()
                .clamp(0.0, 255.0) as u8;
            let b = (f64::from(fg_rgb[2]) * alpha_f + f64::from(bg_rgb[2]) * inv)
                .round()
                .clamp(0.0, 255.0) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
            trimap.put_pixel(x, y, Luma([label]));
        }
    }
    (img, trimap)
}

fn recompute_spill_and_norm_from_png(path: &Path) -> (RgbaImage, u64, u64, f64, f64) {
    let rgba = image::open(path).expect("decode output png").to_rgba8();
    let mut transparent_norm = 0_u64;
    let mut semi = 0_u64;
    let mut sg = 0.0_f64;
    let mut sb = 0.0_f64;
    for px in rgba.pixels() {
        let [r, g, b, a] = px.0;
        if a == 0 {
            assert_eq!(
                [r, g, b, a],
                [0, 0, 0, 0],
                "Straight Alpha violation: alpha==0 pixel had non-zero RGB {:?}",
                px.0
            );
            transparent_norm += 1;
        } else if a < 255 {
            semi += 1;
            sg += f64::from(g.saturating_sub(r.max(b))) / 255.0;
            sb += f64::from(b.saturating_sub(r.max(g))) / 255.0;
        }
    }
    let mg = if semi > 0 { sg / semi as f64 } else { 0.0 };
    let mb = if semi > 0 { sb / semi as f64 } else { 0.0 };
    (rgba, transparent_norm, semi, mg, mb)
}

#[test]
fn s1_mcp_150_catalog_sync_and_five_way_byte_parity() {
    let tmp = TempDir::new("s1");
    let input_path = tmp.join("input_green.png");
    let trimap_path = tmp.join("trimap.png");
    let (img, trimap) = build_chroma_composite_and_trimap(96, 96, [220, 75, 45], [20, 220, 40]);
    write_rgba_png(&input_path, &img);
    write_l8_png(&trimap_path, &trimap);

    // 1. CLI help & list-ops show 150 catalog / 153 full tools.
    let (hc, help_text, _) = run_cli(&["--help"]);
    assert_eq!(hc, 0);
    assert!(help_text.contains("153 tools"));
    assert!(help_text.contains("150 operations"));
    assert!(help_text.contains("alpha-matting"));

    let (lc, ops_out, _) = run_cli(&["cli", "list-ops", "--json"]);
    assert_eq!(lc, 0);
    let ops: Value = serde_json::from_str(&ops_out).expect("list-ops json");
    assert_eq!(ops["total_catalog_count"], 150);
    assert_eq!(ops["returned_count"], 150);
    assert_eq!(default_mcp_tools().len(), 150);

    // 2. MCP exposure modes: compact (10, hidden), full (153), toolset photo (29).
    let (mc, compact, _) = run_mcp_stdio(
        &["--tool-exposure", "compact"],
        &[json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})],
    );
    assert_eq!(mc, 0);
    let compact_tools = compact[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(compact_tools.len(), 10);
    assert!(compact_tools
        .iter()
        .all(|t| t["name"] != "photo_alpha_matting"));

    let (mf, full, _) = run_mcp_stdio(
        &["--tool-exposure", "full"],
        &[json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})],
    );
    assert_eq!(mf, 0);
    let full_tools = full[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(full_tools.len(), 153);
    assert!(full_tools
        .iter()
        .any(|t| t["name"] == "photo_alpha_matting"));

    let (mp, photo_ts, _) = run_mcp_stdio(
        &["--toolset", "photo"],
        &[json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": {}})],
    );
    assert_eq!(mp, 0);
    let photo_tools = photo_ts[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(photo_tools.len(), 29);
    assert!(photo_tools
        .iter()
        .any(|t| t["name"] == "photo_alpha_matting"));

    // 3. Progressive discovery with Japanese search terms.
    let app = ShitateyaApp::new();
    let session = McpSession::with_exposure(&app, McpToolExposureConfig::default());
    for kw in ["マッティング", "切り抜き", "色かぶり"] {
        let found = mcp_call_in_process(&session, "search_tools", json!({ "query": kw }))
            .expect("search_tools ok");
        assert!(
            found["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["name"] == "photo_alpha_matting"),
            "Japanese query '{kw}' must discover photo_alpha_matting: {found}"
        );
    }
    let desc = mcp_call_in_process(
        &session,
        "describe_tool",
        json!({ "name": "photo_alpha_matting" }),
    )
    .expect("describe_tool ok");
    assert_eq!(desc["name"], "photo_alpha_matting");
    assert_eq!(desc["category"], "photo");
    let call_desc = mcp_call_in_process(&session, "describe_tool", json!({ "name": "call_tool" }))
        .expect("describe call_tool ok");
    assert!(
        call_desc.to_string().contains("150件"),
        "call_tool description must reflect 150 catalog tools: {call_desc}"
    );
    let call_tool_out = tmp.join("call_tool.png");
    let call_tool_matte = tmp.join("call_tool_matte.png");
    let call_tool_json = mcp_call_in_process(
        &session,
        "call_tool",
        json!({
            "name": "photo_alpha_matting",
            "arguments": {
                "input_path": input_path.to_str().unwrap(),
                "trimap_path": trimap_path.to_str().unwrap(),
                "output_path": call_tool_out.to_str().unwrap(),
                "output_matte_path": call_tool_matte.to_str().unwrap(),
                "radius": 5,
                "epsilon": 1e-4,
                "iterations": 3,
                "edge_shift": 0.0,
                "feather_radius": 0,
                "contrast_boost": 0.0,
                "decontaminate_strength": 1.0,
            }
        }),
    )
    .expect("call_tool photo_alpha_matting ok");
    assert_eq!(call_tool_json["width"], 96);

    // 4. Five-way byte-for-byte parity (with output_matte_path specified):
    //    (1) Bridge, (2) CLI (`cli alpha-matting`), (3) CLI compat (`alpha-matting`),
    //    (4) MCP (`photo_alpha_matting`), (5) Tauri IPC (`photo_alpha_matting`), plus repeat run.
    let b_out = tmp.join("bridge.png");
    let b_matte = tmp.join("bridge_matte.png");
    let b_report = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: input_path.clone(),
        trimap_path: trimap_path.clone(),
        output_path: b_out.clone(),
        output_matte_path: Some(b_matte.clone()),
        radius: Some(5),
        epsilon: Some(1e-4),
        iterations: Some(3),
        edge_shift: Some(0.0),
        feather_radius: Some(0),
        contrast_boost: Some(0.0),
        decontaminate_strength: Some(1.0),
        overwrite: false,
    })
    .expect("bridge ok");
    let b_json = serde_json::to_value(&b_report).unwrap();

    let cli_out = tmp.join("cli.png");
    let cli_matte = tmp.join("cli_matte.png");
    let (cc, cli_stdout, cli_stderr) = run_cli(&[
        "cli",
        "alpha-matting",
        "--input",
        input_path.to_str().unwrap(),
        "--trimap",
        trimap_path.to_str().unwrap(),
        "--output",
        cli_out.to_str().unwrap(),
        "--output-matte",
        cli_matte.to_str().unwrap(),
        "--radius",
        "5",
        "--epsilon",
        "0.0001",
        "--iterations",
        "3",
        "--edge-shift",
        "0.0",
        "--feather-radius",
        "0",
        "--contrast-boost",
        "0.0",
        "--decontaminate-strength",
        "1.0",
        "--json",
    ]);
    assert_eq!(cc, 0, "cli stderr: {cli_stderr}");
    let cli_json: Value = serde_json::from_str(&cli_stdout).expect("pure JSON stdout");

    let compat_out = tmp.join("compat.png");
    let compat_matte = tmp.join("compat_matte.png");
    let (kc, compat_stdout, compat_stderr) = run_cli(&[
        "alpha-matting",
        "--input",
        input_path.to_str().unwrap(),
        "--trimap",
        trimap_path.to_str().unwrap(),
        "--output",
        compat_out.to_str().unwrap(),
        "--output-matte",
        compat_matte.to_str().unwrap(),
        "--radius=5",
        "--epsilon=0.0001",
        "--iterations=3",
        "--edge-shift=-0.0",
        "--feather-radius=0",
        "--contrast-boost=-0.0",
        "--decontaminate-strength=1.0",
        "--json",
    ]);
    assert_eq!(kc, 0, "compat stderr: {compat_stderr}");
    let compat_json: Value = serde_json::from_str(&compat_stdout).expect("compat JSON stdout");

    let mcp_out = tmp.join("mcp.png");
    let mcp_matte = tmp.join("mcp_matte.png");
    let mcp_json = mcp_call_in_process(
        &session,
        "photo_alpha_matting",
        json!({
            "input_path": input_path.to_str().unwrap(),
            "trimap_path": trimap_path.to_str().unwrap(),
            "output_path": mcp_out.to_str().unwrap(),
            "output_matte_path": mcp_matte.to_str().unwrap(),
            "radius": 5,
            "epsilon": 1e-4,
            "iterations": 3,
            "edge_shift": 0.0,
            "feather_radius": 0,
            "contrast_boost": 0.0,
            "decontaminate_strength": 1.0,
        }),
    )
    .expect("mcp ok");

    let ipc_out = tmp.join("ipc.png");
    let ipc_matte = tmp.join("ipc_matte.png");
    let ipc_dto = call_ipc(AlphaMattingImageInput {
        input_path: input_path.to_string_lossy().to_string(),
        trimap_path: trimap_path.to_string_lossy().to_string(),
        output_path: ipc_out.to_string_lossy().to_string(),
        output_matte_path: Some(ipc_matte.to_string_lossy().to_string()),
        radius: Some(5),
        epsilon: Some(1e-4),
        iterations: Some(3),
        edge_shift: Some(-0.0),
        feather_radius: Some(0),
        contrast_boost: Some(-0.0),
        decontaminate_strength: Some(1.0),
        overwrite: Some(false),
    })
    .expect("ipc ok");
    let ipc_json = ipc_dto_to_snake(&ipc_dto);

    let rep_out = tmp.join("repeat.png");
    let rep_matte = tmp.join("repeat_matte.png");
    let rep_report = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: input_path.clone(),
        trimap_path: trimap_path.clone(),
        output_path: rep_out.clone(),
        output_matte_path: Some(rep_matte.clone()),
        radius: Some(5),
        epsilon: Some(1e-4),
        iterations: Some(3),
        edge_shift: Some(0.0),
        feather_radius: Some(0),
        contrast_boost: Some(0.0),
        decontaminate_strength: Some(1.0),
        overwrite: false,
    })
    .expect("repeat ok");
    let rep_json = serde_json::to_value(&rep_report).unwrap();

    let base_fg = fs::read(&b_out).unwrap();
    let base_matte = fs::read(&b_matte).unwrap();
    let base_meta = strip_volatile(&b_json);
    assert_no_neg_zero_or_non_finite(&b_json, "bridge");

    for (label, fg_p, m_p, rep) in [
        ("cli", &cli_out, &cli_matte, &cli_json),
        ("compat", &compat_out, &compat_matte, &compat_json),
        ("mcp", &mcp_out, &mcp_matte, &mcp_json),
        ("ipc", &ipc_out, &ipc_matte, &ipc_json),
        ("repeat", &rep_out, &rep_matte, &rep_json),
    ] {
        assert_eq!(fs::read(fg_p).unwrap(), base_fg, "{label} fg PNG mismatch");
        assert_eq!(
            fs::read(m_p).unwrap(),
            base_matte,
            "{label} matte PNG mismatch"
        );
        assert_no_neg_zero_or_non_finite(rep, label);
        assert_eq!(strip_volatile(rep), base_meta, "{label} report mismatch");
    }

    // 5. Omitting output_matte_path produces no matte file and null matte fields.
    let nomatte_out = tmp.join("nomatte.png");
    let nomatte_rep = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: input_path.clone(),
        trimap_path: trimap_path.clone(),
        output_path: nomatte_out.clone(),
        output_matte_path: None,
        overwrite: false,
        ..Default::default()
    })
    .expect("no-matte ok");
    assert!(nomatte_out.is_file());
    assert!(nomatte_rep.output_matte_path.is_none());
    assert!(nomatte_rep.matte_bytes.is_none());
    assert_eq!(count_matte_tmp(&tmp.path), 0);
}

#[test]
fn s2_spill_reduction_straight_alpha_refinements_and_multiformat() {
    let tmp = TempDir::new("s2");

    // 1. Green screen decontamination quantitative verification (with alpha_matte bit-exact invariant).
    let g_in = tmp.join("green_in.png");
    let g_tri = tmp.join("green_tri.png");
    let (g_img, g_trimap) = build_chroma_composite_and_trimap(96, 96, [220, 75, 45], [20, 220, 40]);
    write_rgba_png(&g_in, &g_img);
    write_l8_png(&g_tri, &g_trimap);

    let g_off_out = tmp.join("g_off.png");
    let g_off_m = tmp.join("g_off_m.png");
    let g_off = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: g_off_out.clone(),
        output_matte_path: Some(g_off_m.clone()),
        decontaminate_strength: Some(0.0),
        ..Default::default()
    })
    .expect("green off");

    let g_on_out = tmp.join("g_on.png");
    let g_on_m = tmp.join("g_on_m.png");
    let g_on = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: g_on_out.clone(),
        output_matte_path: Some(g_on_m.clone()),
        decontaminate_strength: Some(1.0),
        ..Default::default()
    })
    .expect("green on");

    assert_eq!(
        fs::read(&g_off_m).unwrap(),
        fs::read(&g_on_m).unwrap(),
        "alpha matte must be bit-exact invariant across decontaminate_strength"
    );
    assert!(g_on.semi_transparent_pixels > 0);
    assert!(g_on.decontaminated_pixels > 0);
    assert!(
        g_on.spill_green_mean_after < g_off.spill_green_mean_after,
        "expected green spill reduction: on={} vs off={}",
        g_on.spill_green_mean_after,
        g_off.spill_green_mean_after
    );

    // Independent re-decode verification of spill & transparent normalization & L8 matte match.
    let (decoded_g, tnorm, semi, re_sg, re_sb) = recompute_spill_and_norm_from_png(&g_on_out);
    let decoded_gm = image::open(&g_on_m).unwrap().to_luma8();
    assert_eq!(tnorm, g_on.transparent_normalized_pixels);
    assert_eq!(semi, g_on.semi_transparent_pixels);
    assert!((re_sg - g_on.spill_green_mean_after).abs() <= 1e-12);
    assert!((re_sb - g_on.spill_blue_mean_after).abs() <= 1e-12);
    for (rgba_px, luma_px) in decoded_g.pixels().zip(decoded_gm.pixels()) {
        assert_eq!(rgba_px.0[3], luma_px.0[0]);
    }

    // 2. Blue screen decontamination quantitative verification.
    let b_in = tmp.join("blue_in.png");
    let b_tri = tmp.join("blue_tri.png");
    let (b_img, b_trimap) =
        build_chroma_composite_and_trimap(96, 96, [220, 110, 45], [20, 60, 235]);
    write_rgba_png(&b_in, &b_img);
    write_l8_png(&b_tri, &b_trimap);

    let b_off = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: b_in.clone(),
        trimap_path: b_tri.clone(),
        output_path: tmp.join("b_off.png"),
        output_matte_path: Some(tmp.join("b_off_m.png")),
        decontaminate_strength: Some(0.0),
        ..Default::default()
    })
    .expect("blue off");
    let b_on_out = tmp.join("b_on.png");
    let b_on_m = tmp.join("b_on_m.png");
    let b_on = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: b_in.clone(),
        trimap_path: b_tri.clone(),
        output_path: b_on_out.clone(),
        output_matte_path: Some(b_on_m.clone()),
        decontaminate_strength: Some(1.0),
        ..Default::default()
    })
    .expect("blue on");
    assert_eq!(
        fs::read(tmp.join("b_off_m.png")).unwrap(),
        fs::read(&b_on_m).unwrap()
    );
    assert!(b_on.semi_transparent_pixels > 0);
    assert!(b_on.decontaminated_pixels > 0);
    assert!(
        b_on.spill_blue_mean_after < b_off.spill_blue_mean_after,
        "expected blue spill reduction: on={} vs off={}",
        b_on.spill_blue_mean_after,
        b_off.spill_blue_mean_after
    );
    let (_, _, _, re_bg, re_bb) = recompute_spill_and_norm_from_png(&b_on_out);
    assert!((re_bg - b_on.spill_green_mean_after).abs() <= 1e-12);
    assert!((re_bb - b_on.spill_blue_mean_after).abs() <= 1e-12);

    // 3. Hidden RGB under input alpha==0 never leaks & definite foreground with alpha==0 -> [0,0,0,255].
    let mut hid_a = g_img.clone();
    let mut hid_b = g_img.clone();
    hid_a.put_pixel(0, 0, Rgba([255, 0, 128, 0]));
    hid_b.put_pixel(0, 0, Rgba([0, 255, 255, 0]));
    hid_a.put_pixel(48, 48, Rgba([255, 10, 10, 0]));
    hid_b.put_pixel(48, 48, Rgba([10, 255, 255, 0]));
    let ha_p = tmp.join("hid_a.png");
    let hb_p = tmp.join("hid_b.png");
    write_rgba_png(&ha_p, &hid_a);
    write_rgba_png(&hb_p, &hid_b);
    let ha_out = tmp.join("hid_a_out.png");
    let hb_out = tmp.join("hid_b_out.png");
    let ha_m = tmp.join("hid_a_m.png");
    let hb_m = tmp.join("hid_b_m.png");
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: ha_p,
        trimap_path: g_tri.clone(),
        output_path: ha_out.clone(),
        output_matte_path: Some(ha_m.clone()),
        ..Default::default()
    })
    .unwrap();
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: hb_p,
        trimap_path: g_tri.clone(),
        output_path: hb_out.clone(),
        output_matte_path: Some(hb_m.clone()),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(fs::read(&ha_out).unwrap(), fs::read(&hb_out).unwrap());
    assert_eq!(fs::read(&ha_m).unwrap(), fs::read(&hb_m).unwrap());
    let dec_ha = image::open(&ha_out).unwrap().to_rgba8();
    assert_eq!(dec_ha.get_pixel(0, 0).0, [0, 0, 0, 0]);
    assert_eq!(dec_ha.get_pixel(48, 48).0, [0, 0, 0, 255]);

    // 4. Boundary refinements produce expected directional changes.
    let e_neg = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("e_neg.png"),
        edge_shift: Some(-0.5),
        ..Default::default()
    })
    .unwrap();
    let e_pos = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("e_pos.png"),
        edge_shift: Some(0.5),
        ..Default::default()
    })
    .unwrap();
    assert!(e_neg.mean_unknown_alpha < g_on.mean_unknown_alpha);
    assert!(e_pos.mean_unknown_alpha > g_on.mean_unknown_alpha);

    let f_out = tmp.join("feather.png");
    let f_m = tmp.join("feather_m.png");
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: f_out,
        output_matte_path: Some(f_m.clone()),
        feather_radius: Some(3),
        ..Default::default()
    })
    .unwrap();
    assert_ne!(fs::read(&f_m).unwrap(), fs::read(&g_on_m).unwrap());

    let c_m = tmp.join("contrast_m.png");
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("contrast.png"),
        output_matte_path: Some(c_m.clone()),
        contrast_boost: Some(0.8),
        ..Default::default()
    })
    .unwrap();
    assert_ne!(fs::read(&c_m).unwrap(), fs::read(&g_on_m).unwrap());

    let r2_m = tmp.join("r2_m.png");
    let r10_m = tmp.join("r10_m.png");
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("r2.png"),
        output_matte_path: Some(r2_m.clone()),
        radius: Some(2),
        ..Default::default()
    })
    .unwrap();
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("r10.png"),
        output_matte_path: Some(r10_m.clone()),
        radius: Some(10),
        ..Default::default()
    })
    .unwrap();
    assert_ne!(fs::read(&r2_m).unwrap(), fs::read(&r10_m).unwrap());

    let ep_lo = tmp.join("ep_lo_m.png");
    let ep_hi = tmp.join("ep_hi_m.png");
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("ep_lo.png"),
        output_matte_path: Some(ep_lo.clone()),
        epsilon: Some(1e-6),
        ..Default::default()
    })
    .unwrap();
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("ep_hi.png"),
        output_matte_path: Some(ep_hi.clone()),
        epsilon: Some(0.5),
        ..Default::default()
    })
    .unwrap();
    assert_ne!(fs::read(&ep_lo).unwrap(), fs::read(&ep_hi).unwrap());

    let it1 = tmp.join("it1_m.png");
    let it5 = tmp.join("it5_m.png");
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("it1.png"),
        output_matte_path: Some(it1.clone()),
        iterations: Some(1),
        ..Default::default()
    })
    .unwrap();
    execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: tmp.join("it5.png"),
        output_matte_path: Some(it5.clone()),
        iterations: Some(5),
        ..Default::default()
    })
    .unwrap();
    assert_ne!(fs::read(&it1).unwrap(), fs::read(&it5).unwrap());

    // unknown_pixels == 0 yields mean_unknown_alpha == 0.0.
    let mut binary_tri = GrayImage::from_pixel(96, 96, Luma([0]));
    for y in 24..72 {
        for x in 24..72 {
            binary_tri.put_pixel(x, y, Luma([255]));
        }
    }
    let bin_tri_p = tmp.join("bin_tri.png");
    write_l8_png(&bin_tri_p, &binary_tri);
    let bin_rep = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: bin_tri_p,
        output_path: tmp.join("bin_out.png"),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(bin_rep.unknown_pixels, 0);
    assert_eq!(bin_rep.mean_unknown_alpha, 0.0);

    // 5. Multi-format inputs (PNG, JPEG, WebP, AVIF) + trimap multi-format (anti-collapse check).
    let g_rgb = RgbImage::from_fn(96, 96, |x, y| {
        let p = g_img.get_pixel(x, y).0;
        Rgb([p[0], p[1], p[2]])
    });
    let tri_rgb = RgbImage::from_fn(96, 96, |x, y| {
        let v = g_trimap.get_pixel(x, y).0[0];
        Rgb([v, v, v])
    });
    let tri_rgba = RgbaImage::from_fn(96, 96, |x, y| {
        let v = g_trimap.get_pixel(x, y).0[0];
        Rgba([v, v, v, 255])
    });

    let in_jpg = tmp.join("in.jpg");
    let in_webp = tmp.join("in.webp");
    let in_avif = tmp.join("in.avif");
    let tri_jpg = tmp.join("tri.jpg");
    let tri_webp = tmp.join("tri.webp");
    let tri_avif = tmp.join("tri.avif");
    write_jpeg(&in_jpg, &g_rgb, 95);
    write_lossless_webp(&in_webp, &g_img);
    write_avif(&in_avif, &g_img, 85, 6);
    write_jpeg(&tri_jpg, &tri_rgb, 100);
    write_lossless_webp(&tri_webp, &tri_rgba);
    write_avif(&tri_avif, &tri_rgba, 98, 6);

    for (tag, inp, tri, exp_in_fmt, exp_tri_fmt) in [
        ("jpg_in", &in_jpg, &g_tri, "jpeg", "png"),
        ("webp_in", &in_webp, &g_tri, "webp", "png"),
        ("avif_in", &in_avif, &g_tri, "avif", "png"),
        ("jpg_tri", &g_in, &tri_jpg, "png", "jpeg"),
        ("webp_tri", &g_in, &tri_webp, "png", "webp"),
        ("avif_tri", &g_in, &tri_avif, "png", "avif"),
    ] {
        let out_p = tmp.join(&format!("mf_{tag}.png"));
        let rep = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
            input_path: inp.clone(),
            trimap_path: tri.clone(),
            output_path: out_p.clone(),
            ..Default::default()
        })
        .unwrap_or_else(|e| panic!("multiformat {tag} failed: {e}"));
        assert_eq!(rep.input_format, exp_in_fmt, "{tag}");
        assert_eq!(rep.trimap_format, exp_tri_fmt, "{tag}");
        assert!(
            rep.foreground_pixels > 0 && rep.background_pixels > 0,
            "{tag} collapsed into all-unknown (fg={} bg={} unk={})",
            rep.foreground_pixels,
            rep.background_pixels,
            rep.unknown_pixels
        );
        let (_, tnorm_mf, _, _, _) = recompute_spill_and_norm_from_png(&out_p);
        assert_eq!(tnorm_mf, rep.transparent_normalized_pixels);
    }
    assert_eq!(count_matte_tmp(&tmp.path), 0);
}

#[test]
fn s3_security_validation_cli_duplicates_and_nondestructive_overwrite() {
    let tmp = TempDir::new("s3");
    let (img, trimap) = build_chroma_composite_and_trimap(48, 48, [220, 75, 45], [20, 220, 40]);
    let g_in = tmp.join("in.png");
    let g_tri = tmp.join("tri.png");
    let small_tri = tmp.join("small_tri.png");
    write_rgba_png(&g_in, &img);
    write_l8_png(&g_tri, &trimap);
    write_l8_png(&small_tri, &GrayImage::from_pixel(32, 32, Luma([128])));

    // Disguised SVG, bad magic, corrupt PNG, oversized PNG header (> 16,777,216 px).
    let svg_png = tmp.join("fake_svg.png");
    fs::write(&svg_png, b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").unwrap();
    let bad_ext_magic = tmp.join("jpg_as_png.png");
    let rgb = RgbImage::from_pixel(16, 16, Rgb([10, 20, 30]));
    write_jpeg(&bad_ext_magic, &rgb, 80);
    let corrupt_png = tmp.join("corrupt.png");
    fs::write(&corrupt_png, b"\x89PNG\r\n\x1a\nbad-data").unwrap();
    let huge_png = tmp.join("huge.png");
    {
        // Minimal PNG signature + IHDR claiming 5000x5000 (rejected before full decode).
        let mut hdr = Vec::new();
        hdr.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        hdr.extend_from_slice(&13_u32.to_be_bytes());
        hdr.extend_from_slice(b"IHDR");
        hdr.extend_from_slice(&5000_u32.to_be_bytes());
        hdr.extend_from_slice(&5000_u32.to_be_bytes());
        hdr.extend_from_slice(&[8, 6, 0, 0, 0]);
        hdr.extend_from_slice(&0_u32.to_be_bytes());
        let mut f = File::create(&huge_png).unwrap();
        f.write_all(&hdr).unwrap();
    }

    // Existing outputs preserved across failures even with overwrite=true.
    let exist_fg = tmp.join("exist_fg.png");
    let exist_matte = tmp.join("exist_matte.png");
    fs::write(&exist_fg, b"ORIG-FG-BYTES").unwrap();
    fs::write(&exist_matte, b"ORIG-MATTE-BYTES").unwrap();

    // Symlinks (normal + dangling) and Unix hardlink.
    #[cfg(unix)]
    let (sym_in, sym_out, sym_dangling, hard_in) = {
        use std::os::unix::fs::symlink;
        let si = tmp.join("sym_in.png");
        let so = tmp.join("sym_out.png");
        let sd = tmp.join("sym_dangling.png");
        let hi = tmp.join("hard_in.png");
        symlink(&g_in, &si).unwrap();
        symlink(&exist_fg, &so).unwrap();
        symlink(tmp.join("nonexistent_target.png"), &sd).unwrap();
        fs::hard_link(&g_in, &hi).unwrap();
        (si, so, sd, hi)
    };

    // Partial existing check with overwrite=false must not create the missing sibling.
    let new_fg_only = tmp.join("new_fg_only.png");
    let res_partial = execute_alpha_matting_image_file(&AlphaMattingImageRequest {
        input_path: g_in.clone(),
        trimap_path: g_tri.clone(),
        output_path: new_fg_only.clone(),
        output_matte_path: Some(exist_matte.clone()),
        overwrite: false,
        ..Default::default()
    });
    assert!(res_partial.is_err());
    assert!(!new_fg_only.exists());

    // Table of bridge rejections against existing outputs with overwrite=true.
    let bad_reqs: Vec<(&str, AlphaMattingImageRequest)> = vec![
        (
            "empty_input",
            AlphaMattingImageRequest {
                input_path: PathBuf::from("   "),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(exist_matte.clone()),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "traversal_input",
            AlphaMattingImageRequest {
                input_path: PathBuf::from("../escape.png"),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "empty_matte",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(PathBuf::from("  ")),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "non_png_output",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: tmp.join("bad.jpg"),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "non_png_matte",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(tmp.join("bad_m.webp")),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "disguised_svg",
            AlphaMattingImageRequest {
                input_path: svg_png,
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(exist_matte.clone()),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "magic_mismatch",
            AlphaMattingImageRequest {
                input_path: bad_ext_magic,
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(exist_matte.clone()),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "corrupt_png",
            AlphaMattingImageRequest {
                input_path: corrupt_png,
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(exist_matte.clone()),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "pixel_budget_exceeded",
            AlphaMattingImageRequest {
                input_path: huge_png,
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(exist_matte.clone()),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "dim_mismatch",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: small_tri,
                output_path: exist_fg.clone(),
                output_matte_path: Some(exist_matte.clone()),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "same_output_and_matte",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                output_matte_path: Some(exist_fg.clone()),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "nan_epsilon",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                epsilon: Some(f64::NAN),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "inf_edge_shift",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                edge_shift: Some(f64::INFINITY),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "bad_radius",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                radius: Some(0),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "bad_iterations",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                iterations: Some(9),
                overwrite: true,
                ..Default::default()
            },
        ),
        (
            "bad_feather",
            AlphaMattingImageRequest {
                input_path: g_in.clone(),
                trimap_path: g_tri.clone(),
                output_path: exist_fg.clone(),
                feather_radius: Some(17),
                overwrite: true,
                ..Default::default()
            },
        ),
    ];

    for (name, req) in bad_reqs {
        assert!(
            execute_alpha_matting_image_file(&req).is_err(),
            "expected error for {name}"
        );
    }

    #[cfg(unix)]
    {
        for (name, req) in [
            (
                "symlink_input",
                AlphaMattingImageRequest {
                    input_path: sym_in,
                    trimap_path: g_tri.clone(),
                    output_path: exist_fg.clone(),
                    overwrite: true,
                    ..Default::default()
                },
            ),
            (
                "symlink_output",
                AlphaMattingImageRequest {
                    input_path: g_in.clone(),
                    trimap_path: g_tri.clone(),
                    output_path: sym_out,
                    overwrite: true,
                    ..Default::default()
                },
            ),
            (
                "dangling_symlink_matte",
                AlphaMattingImageRequest {
                    input_path: g_in.clone(),
                    trimap_path: g_tri.clone(),
                    output_path: exist_fg.clone(),
                    output_matte_path: Some(sym_dangling),
                    overwrite: true,
                    ..Default::default()
                },
            ),
            (
                "hardlink_collision",
                AlphaMattingImageRequest {
                    input_path: g_in.clone(),
                    trimap_path: g_tri.clone(),
                    output_path: hard_in,
                    overwrite: true,
                    ..Default::default()
                },
            ),
        ] {
            assert!(
                execute_alpha_matting_image_file(&req).is_err(),
                "expected error for {name}"
            );
        }
    }

    // MCP rejects unknown key and empty/whitespace output_matte_path.
    let app = ShitateyaApp::new();
    let session = McpSession::with_exposure(&app, McpToolExposureConfig::default());
    assert!(mcp_call_in_process(
        &session,
        "photo_alpha_matting",
        json!({
            "input_path": g_in.to_str().unwrap(),
            "trimap_path": g_tri.to_str().unwrap(),
            "output_path": exist_fg.to_str().unwrap(),
            "unknown_flag": true
        }),
    )
    .is_err());
    for blank in ["", "   "] {
        assert!(mcp_call_in_process(
            &session,
            "photo_alpha_matting",
            json!({
                "input_path": g_in.to_str().unwrap(),
                "trimap_path": g_tri.to_str().unwrap(),
                "output_path": exist_fg.to_str().unwrap(),
                "output_matte_path": blank,
                "overwrite": true
            }),
        )
        .is_err());
    }

    // IPC rejects empty output_matte_path and NaN.
    assert!(call_ipc(AlphaMattingImageInput {
        input_path: g_in.to_string_lossy().to_string(),
        trimap_path: g_tri.to_string_lossy().to_string(),
        output_path: exist_fg.to_string_lossy().to_string(),
        output_matte_path: Some("   ".to_string()),
        radius: None,
        epsilon: None,
        iterations: None,
        edge_shift: None,
        feather_radius: None,
        contrast_boost: None,
        decontaminate_strength: None,
        overwrite: Some(true),
    })
    .is_err());
    assert!(call_ipc(AlphaMattingImageInput {
        input_path: g_in.to_string_lossy().to_string(),
        trimap_path: g_tri.to_string_lossy().to_string(),
        output_path: exist_fg.to_string_lossy().to_string(),
        output_matte_path: None,
        radius: None,
        epsilon: Some(f64::NAN),
        iterations: None,
        edge_shift: None,
        feather_radius: None,
        contrast_boost: None,
        decontaminate_strength: None,
        overwrite: Some(true),
    })
    .is_err());

    // CLI duplicate/unknown/positional/missing flags return exit code 2 on both entrypoints.
    let g_in_s = g_in.to_str().unwrap();
    let g_tri_s = g_tri.to_str().unwrap();
    let ex_fg_s = exist_fg.to_str().unwrap();
    for prefix in [&["cli", "alpha-matting"][..], &["alpha-matting"][..]] {
        let cases: &[&[&str]] = &[
            &[
                "--input", g_in_s, "--input", g_in_s, "--trimap", g_tri_s, "--output", ex_fg_s,
            ],
            &[
                "--input",
                g_in_s,
                "--input=other.png",
                "--trimap",
                g_tri_s,
                "--output",
                ex_fg_s,
            ],
            &[
                "--input",
                g_in_s,
                "--trimap",
                g_tri_s,
                "--output",
                ex_fg_s,
                "--radius",
                "4",
                "--radius=6",
            ],
            &[
                "--input",
                g_in_s,
                "--trimap",
                g_tri_s,
                "--output",
                ex_fg_s,
                "--overwrite",
                "--overwrite",
            ],
            &[
                "--input", g_in_s, "--trimap", g_tri_s, "--output", ex_fg_s, "--json", "--json",
            ],
            &[
                "--input",
                g_in_s,
                "--trimap",
                g_tri_s,
                "--output",
                ex_fg_s,
                "--unknown-opt",
            ],
            &[
                "--input",
                g_in_s,
                "--trimap",
                g_tri_s,
                "--output",
                ex_fg_s,
                "extra_pos",
            ],
            &["--input", g_in_s, "--output", ex_fg_s],
            &[
                "--input", g_in_s, "--trimap", g_tri_s, "--output", ex_fg_s, "--radius",
            ],
            &[
                "--input", g_in_s, "--trimap", g_tri_s, "--output", ex_fg_s, "--radius", "abc",
            ],
            &[
                "--input",
                g_in_s,
                "--trimap",
                g_tri_s,
                "--output",
                ex_fg_s,
                "--epsilon",
                "NaN",
            ],
        ];
        for tail in cases {
            let mut full: Vec<&str> = Vec::with_capacity(prefix.len() + tail.len());
            full.extend_from_slice(prefix);
            full.extend_from_slice(tail);
            let (code, _, _) = run_cli(&full);
            assert_eq!(code, 2, "expected exit 2 for CLI args {full:?}");
        }
        // Valid syntax with failing runtime validation (existing output without --overwrite) returns exit code 1.
        let mut runtime_err: Vec<&str> = prefix.to_vec();
        runtime_err
            .extend_from_slice(&["--input", g_in_s, "--trimap", g_tri_s, "--output", ex_fg_s]);
        let (code, _, _) = run_cli(&runtime_err);
        assert_eq!(
            code, 1,
            "expected exit 1 for CLI runtime error {runtime_err:?}"
        );
    }

    // Existing files remain untouched and zero temp files remain.
    assert_eq!(fs::read(&exist_fg).unwrap(), b"ORIG-FG-BYTES");
    assert_eq!(fs::read(&exist_matte).unwrap(), b"ORIG-MATTE-BYTES");
    assert_eq!(count_matte_tmp(&tmp.path), 0);
}
