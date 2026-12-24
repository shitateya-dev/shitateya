//! E2E scenario tests for Issue #1315: Pure-Rust photo restoration
//! (NLM luma/chroma denoise, DCP dehaze, midtone clarity, halo-suppressed sharpening)
//! across CLI (`shitateya [cli] photo-restore`), MCP (`shitateya_restore_photo`,
//! catalog 150 / full 153 / `--toolset photo` 29), and Tauri IPC
//! (`shitateya_lib::commands::photo::shitateya_restore_photo`).
//!
//! Reference scenario: `docs/system/scenarios/photo-restoration-e2e-1315.md`

use std::fs;
use std::io::{BufRead, BufReader, Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::{
    DynamicImage, ExtendedColorType, ImageEncoder, ImageFormat, ImageReader, Rgba, RgbaImage,
};
use serde_json::{json, Value};
use shitateya_core::shared::image_io::{decode_avif_bytes, encode_avif_rgba8, is_avif_bytes};
use shitateya_lib::commands::photo::shitateya_restore_photo;
use shitateya_lib::contracts::RestorePhotoImageInput;

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

const KR: f64 = 0.2126;
const KG: f64 = 0.7152;
const KB: f64 = 0.0722;
const CB_SCALE: f64 = 2.0 * (1.0 - KB);
const CR_SCALE: f64 = 2.0 * (1.0 - KR);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya-photo-restore-1315-{label}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }

    fn join(&self, name: impl AsRef<Path>) -> PathBuf {
        self.path.join(name)
    }

    fn assert_no_tmp_leftovers(&self) {
        let mut leftovers = Vec::new();
        for entry in fs::read_dir(&self.path).expect("read_dir") {
            let entry = entry.expect("dir entry");
            let name = entry.file_name().to_string_lossy().to_string();
            if name.contains(".shitateya-restore-") || name.contains(".shitateya-tmp-") {
                leftovers.push(name);
            }
        }
        assert!(
            leftovers.is_empty(),
            "leftover temporary files in {}: {:?}",
            self.path.display(),
            leftovers
        );
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn bin_path() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_shitateya"))
}

fn run_cli(args: &[&str]) -> Output {
    Command::new(bin_path())
        .args(args)
        .output()
        .expect("spawn shitateya")
}

fn run_cli_json(args: &[&str]) -> Value {
    let out = run_cli(args);
    assert_eq!(
        out.status.code(),
        Some(0),
        "CLI failed: args={args:?}\nstdout={}\nstderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8(out.stdout).expect("utf8 stdout");
    serde_json::from_str(&stdout).unwrap_or_else(|err| {
        panic!("CLI --json stdout must be pure JSON ({err}): {stdout}");
    })
}

fn mcp_roundtrip(extra_args: &[&str], requests: &[Value]) -> Vec<Value> {
    let mut cmd = Command::new(bin_path());
    cmd.arg("mcp");
    cmd.args(extra_args);
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn shitateya mcp");

    {
        let stdin = child.stdin.as_mut().expect("stdin");
        for req in requests {
            writeln!(stdin, "{req}").expect("write mcp req");
        }
        stdin.flush().expect("flush mcp stdin");
    }
    drop(child.stdin.take());

    let stdout = child.stdout.take().expect("stdout");
    let responses: Vec<Value> = BufReader::new(stdout)
        .lines()
        .map(|line| serde_json::from_str(&line.expect("read line")).expect("parse mcp json"))
        .collect();
    let status = child.wait().expect("wait mcp");
    assert!(status.success(), "mcp exited with {status:?}");
    responses
}

fn call_mcp_restore(args: Value) -> Result<Value, Value> {
    let resps = mcp_roundtrip(
        &[],
        &[json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "shitateya_restore_photo",
                "arguments": args
            }
        })],
    );
    assert_eq!(resps.len(), 1);
    let r = &resps[0];
    if let Some(err) = r.get("error") {
        return Err(err.clone());
    }
    let result = &r["result"];
    if result["isError"].as_bool() == Some(true) {
        return Err(result.clone());
    }
    let text = result["content"][0]["text"]
        .as_str()
        .expect("mcp content text");
    Ok(serde_json::from_str(text).expect("mcp json report"))
}

fn call_ipc_restore(input: RestorePhotoImageInput) -> Result<Value, String> {
    tauri::async_runtime::block_on(shitateya_restore_photo(input))
        .map(|dto| {
            // Convert camelCase IPC DTO to canonical snake_case shape matching CLI/MCP for exact comparison.
            json!({
                "output_path": dto.output_path,
                "width": dto.width,
                "height": dto.height,
                "input_format": dto.input_format,
                "output_format": dto.output_format,
                "applied_preset": dto.applied_preset,
                "strength": dto.strength,
                "active_pixels": dto.active_pixels,
                "transparent_pixels": dto.transparent_pixels,
                "alpha_preserved": dto.alpha_preserved,
                "luma_noise_reduction_score": dto.luma_noise_reduction_score,
                "chroma_noise_reduction_score": dto.chroma_noise_reduction_score,
                "noise_reduction_db": dto.noise_reduction_db,
                "sharpness_delta": dto.sharpness_delta,
                "dehaze_contrast_gain": dto.dehaze_contrast_gain,
                "estimated_atmospheric_light": dto.estimated_atmospheric_light,
                "mean_transmission": dto.mean_transmission,
                "mean_abs_delta_rgb": dto.mean_abs_delta_rgb,
                "output_bytes": dto.output_bytes,
                "elapsed_ms": dto.elapsed_ms,
            })
        })
        .map_err(|err| err.to_string())
}

fn write_png(path: &Path, img: &RgbaImage) {
    let mut bytes = Vec::new();
    PngEncoder::new(&mut bytes)
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::Rgba8,
        )
        .expect("encode png");
    fs::write(path, bytes).expect("write png");
}

fn read_png(path: &Path) -> RgbaImage {
    let bytes = fs::read(path).expect("read png");
    let mut reader = ImageReader::new(Cursor::new(bytes));
    reader.set_format(ImageFormat::Png);
    reader.decode().expect("decode png").to_rgba8()
}

fn assert_reports_equal(left: &Value, right: &Value, ctx: &str) {
    let lo = strip_nondeterministic(left);
    let ro = strip_nondeterministic(right);
    let lmap = lo.as_object().expect("left obj");
    let rmap = ro.as_object().expect("right obj");
    assert_eq!(lmap.len(), rmap.len(), "{ctx}: field count mismatch");
    for (k, lv) in lmap {
        let rv = rmap
            .get(k)
            .unwrap_or_else(|| panic!("{ctx}: missing key {k}"));
        match (lv, rv) {
            (Value::Number(ln), Value::Number(rn)) => {
                if let (Some(li), Some(ri)) = (ln.as_u64(), rn.as_u64()) {
                    assert_eq!(li, ri, "{ctx}: key {k} mismatch");
                } else {
                    let lf = ln.as_f64().unwrap();
                    let rf = rn.as_f64().unwrap();
                    assert!(
                        (lf - rf).abs() <= 1e-12,
                        "{ctx}: float key {k} mismatch: left={lf:?} right={rf:?}"
                    );
                }
            }
            (Value::Array(la), Value::Array(ra)) => {
                assert_eq!(la.len(), ra.len(), "{ctx}: array len mismatch for {k}");
                for (i, (le, re)) in la.iter().zip(ra.iter()).enumerate() {
                    let lf = le.as_f64().unwrap();
                    let rf = re.as_f64().unwrap();
                    assert!(
                        (lf - rf).abs() <= 1e-12,
                        "{ctx}: array key {k}[{i}] mismatch: left={lf:?} right={rf:?}"
                    );
                }
            }
            _ => assert_eq!(lv, rv, "{ctx}: key {k} mismatch"),
        }
    }
}

fn strip_nondeterministic(report: &Value) -> Value {
    let mut obj = report.as_object().expect("report object").clone();
    obj.remove("output_path");
    obj.remove("elapsed_ms");
    Value::Object(obj)
}

fn assert_no_neg_zero(v: f64, label: &str) {
    assert!(v.is_finite(), "{label} must be finite (got {v})");
    assert!(
        !(v == 0.0 && v.is_sign_negative()),
        "{label} must not be -0.0"
    );
}

fn hf_energy(img: &RgbaImage) -> f64 {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let raw = img.as_raw();
    let to_ycc = |base: usize| {
        let r = f64::from(raw[base]) / 255.0;
        let g = f64::from(raw[base + 1]) / 255.0;
        let b = f64::from(raw[base + 2]) / 255.0;
        let y = KR * r + KG * g + KB * b;
        (y, (b - y) / CB_SCALE, (r - y) / CR_SCALE)
    };
    let mut sum = 0.0;
    let mut count = 0_u64;
    for y in 0..h {
        for x in 0..w {
            let base = (y * w + x) * 4;
            if raw[base + 3] == 0 {
                continue;
            }
            let (yc, cbc, crc) = to_ycc(base);
            let mut ny = 0.0;
            let mut ncb = 0.0;
            let mut ncr = 0.0;
            let mut nc = 0_u32;
            for (nx, nyi, ok) in [
                (x.wrapping_sub(1), y, x > 0),
                (x + 1, y, x + 1 < w),
                (x, y.wrapping_sub(1), y > 0),
                (x, y + 1, y + 1 < h),
            ] {
                if !ok {
                    continue;
                }
                let nb = (nyi * w + nx) * 4;
                if raw[nb + 3] == 0 {
                    continue;
                }
                let (yn, cbn, crn) = to_ycc(nb);
                ny += yn;
                ncb += cbn;
                ncr += crn;
                nc += 1;
            }
            if nc == 0 {
                continue;
            }
            let inv = 1.0 / f64::from(nc);
            let dy = yc - ny * inv;
            let dcb = cbc - ncb * inv;
            let dcr = crc - ncr * inv;
            sum += dy * dy + dcb * dcb + dcr * dcr;
            count += 1;
        }
    }
    sum / (count.max(1) as f64)
}

fn luma_std(img: &RgbaImage) -> f64 {
    let mut sum = 0.0;
    let mut sq = 0.0;
    let mut n = 0_u64;
    for px in img.pixels() {
        if px[3] == 0 {
            continue;
        }
        let y = KR * (f64::from(px[0]) / 255.0)
            + KG * (f64::from(px[1]) / 255.0)
            + KB * (f64::from(px[2]) / 255.0);
        sum += y;
        sq += y * y;
        n += 1;
    }
    if n == 0 {
        return 0.0;
    }
    let mean = sum / (n as f64);
    (sq / (n as f64) - mean * mean).max(0.0).sqrt()
}

fn rms_sobel(img: &RgbaImage) -> f64 {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let raw = img.as_raw();
    let sample = |x: usize, y: usize, fb: f64| {
        let base = (y * w + x) * 4;
        if raw[base + 3] == 0 {
            fb
        } else {
            KR * (f64::from(raw[base]) / 255.0)
                + KG * (f64::from(raw[base + 1]) / 255.0)
                + KB * (f64::from(raw[base + 2]) / 255.0)
        }
    };
    let mut sum = 0.0;
    let mut count = 0_u64;
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let base = (y * w + x) * 4;
            if raw[base + 3] == 0 {
                continue;
            }
            let c = KR * (f64::from(raw[base]) / 255.0)
                + KG * (f64::from(raw[base + 1]) / 255.0)
                + KB * (f64::from(raw[base + 2]) / 255.0);
            let gx = -sample(x - 1, y - 1, c) + sample(x + 1, y - 1, c) - 2.0 * sample(x - 1, y, c)
                + 2.0 * sample(x + 1, y, c)
                - sample(x - 1, y + 1, c)
                + sample(x + 1, y + 1, c);
            let gy = -sample(x - 1, y - 1, c) - 2.0 * sample(x, y - 1, c) - sample(x + 1, y - 1, c)
                + sample(x - 1, y + 1, c)
                + 2.0 * sample(x, y + 1, c)
                + sample(x + 1, y + 1, c);
            sum += gx * gx + gy * gy;
            count += 1;
        }
    }
    (sum / (count.max(1) as f64)).sqrt()
}

fn next_rand(state: &mut u64) -> f64 {
    *state = state
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    let bits = (*state >> 11) as f64;
    bits / ((1_u64 << 53) as f64)
}

fn make_noisy_image(w: u32, h: u32) -> RgbaImage {
    let mut img = RgbaImage::new(w, h);
    let mut rng = 0x51A7_E7A1_1315_u64;
    for y in 0..h {
        for x in 0..w {
            let base_r = if x < w / 2 { 80.0 } else { 150.0 };
            let base_g = 90.0 + (y as f64) * 1.2;
            let base_b = 120.0;
            let luma_n = (next_rand(&mut rng) - 0.5) * 46.0;
            let cr_n = (next_rand(&mut rng) - 0.5) * 40.0;
            let cb_n = (next_rand(&mut rng) - 0.5) * 40.0;
            let r = (base_r + luma_n + cr_n).round().clamp(0.0, 255.0) as u8;
            let g = (base_g + luma_n).round().clamp(0.0, 255.0) as u8;
            let b = (base_b + luma_n + cb_n).round().clamp(0.0, 255.0) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img
}

fn make_hazy_image(w: u32, h: u32) -> RgbaImage {
    let mut img = RgbaImage::new(w, h);
    let atm = [0.86_f64, 0.90, 0.96];
    for y in 0..h {
        for x in 0..w {
            let dark_block = (10..w - 10).contains(&x) && (10..h - 10).contains(&y);
            let clean = if dark_block {
                if (x + y) % 12 < 6 {
                    [0.08, 0.14, 0.22]
                } else {
                    [0.42, 0.28, 0.16]
                }
            } else if y < h / 3 {
                [0.85, 0.89, 0.95]
            } else {
                [0.24, 0.36, 0.20]
            };
            let t = 0.25 + 0.55 * (y as f64 / (h as f64));
            let r = ((clean[0] * t + atm[0] * (1.0 - t)) * 255.0)
                .round()
                .clamp(0.0, 255.0) as u8;
            let g = ((clean[1] * t + atm[1] * (1.0 - t)) * 255.0)
                .round()
                .clamp(0.0, 255.0) as u8;
            let b = ((clean[2] * t + atm[2] * (1.0 - t)) * 255.0)
                .round()
                .clamp(0.0, 255.0) as u8;
            img.put_pixel(x, y, Rgba([r, g, b, 255]));
        }
    }
    img
}

fn make_edge_image(w: u32, h: u32) -> RgbaImage {
    let mut img = RgbaImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let step = ((x as f64) - (w as f64) * 0.5) / 2.2;
            let sig = 1.0 / (1.0 + (-step).exp());
            let v = (40.0 + sig * 170.0).round().clamp(0.0, 255.0) as u8;
            img.put_pixel(x, y, Rgba([v, v, v, 255]));
        }
    }
    img
}

fn make_transparent_fixture(w: u32, h: u32) -> RgbaImage {
    let mut img = make_noisy_image(w, h);
    for y in 0..h {
        for x in 0..w {
            if x < 10 {
                // Hidden distinct RGB under alpha=0.
                img.put_pixel(x, y, Rgba([213, 17, 99, 0]));
            } else if x < 18 {
                let mut px = *img.get_pixel(x, y);
                px[3] = 128;
                img.put_pixel(x, y, px);
            }
        }
    }
    img
}

fn make_oversized_png_header(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    bytes.extend_from_slice(&13_u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    bytes.extend_from_slice(&[0, 0, 0, 0]); // dummy CRC (dimensions checked before decode)
    bytes
}

fn base_ipc_input(input_path: &Path, output_path: &Path) -> RestorePhotoImageInput {
    RestorePhotoImageInput {
        input_path: input_path.to_string_lossy().to_string(),
        output_path: output_path.to_string_lossy().to_string(),
        preset: None,
        luma_denoise: None,
        chroma_denoise: None,
        patch_radius: None,
        search_radius: None,
        dehaze: None,
        clarity: None,
        sharpen_amount: None,
        sharpen_radius: None,
        sharpen_threshold: None,
        strength: None,
        output_format: None,
        quality: None,
        speed: None,
        overwrite: None,
    }
}

#[test]
fn s1_three_path_parity_and_mcp_catalog_147_sync() {
    let tmp = TempDir::new("s1-parity");
    let input = tmp.join("input.png");
    let out_cli = tmp.join("out_cli.png");
    let out_compat = tmp.join("out_compat.png");
    let out_mcp_direct = tmp.join("out_mcp_direct.png");
    let out_mcp_call = tmp.join("out_mcp_call.png");
    let out_ipc = tmp.join("out_ipc.png");
    write_png(&input, &make_noisy_image(48, 36));

    // CLI info & help registration
    let info = run_cli_json(&["cli", "info"]);
    let cmds = info["commands"].as_array().expect("commands array");
    assert!(cmds.iter().any(|c| c == "photo-restore"));
    let help = run_cli(&["--help"]);
    assert!(help.status.success());
    let help_text = String::from_utf8_lossy(&help.stdout);
    assert!(help_text.contains("photo-restore"));
    assert!(help_text.contains("153 tools"));
    assert!(help_text.contains("150 operations"));

    // MCP compact (10 resident, not exposing shitateya_restore_photo), full (153), toolset photo (29)
    let compact = mcp_roundtrip(
        &[],
        &[json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})],
    );
    let compact_tools = compact[0]["result"]["tools"]
        .as_array()
        .expect("compact tools");
    assert_eq!(compact_tools.len(), 10);
    assert!(compact_tools
        .iter()
        .all(|t| t["name"] != "shitateya_restore_photo"));

    let full = mcp_roundtrip(
        &["--tool-exposure", "full"],
        &[json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})],
    );
    assert_eq!(full[0]["result"]["tools"].as_array().unwrap().len(), 153);

    let photo_ts = mcp_roundtrip(
        &["--toolset", "photo"],
        &[json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})],
    );
    assert_eq!(photo_ts[0]["result"]["tools"].as_array().unwrap().len(), 29);

    // Progressive discovery flow: search_tools -> describe_tool -> call_tool
    let disc = mcp_roundtrip(
        &[],
        &[
            json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "search_tools", "arguments": {"category": "photo", "query": "restore"}}
            }),
            json!({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call",
                "params": {"name": "describe_tool", "arguments": {"name": "shitateya_restore_photo"}}
            }),
            json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": {
                    "name": "call_tool",
                    "arguments": {
                        "name": "shitateya_restore_photo",
                        "arguments": {
                            "input_path": input.to_string_lossy(),
                            "output_path": out_mcp_call.to_string_lossy(),
                            "preset": "night_iso"
                        }
                    }
                }
            }),
        ],
    );
    let search_text = disc[0]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(search_text.contains("shitateya_restore_photo"));
    let desc_text = disc[1]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(desc_text.contains("luma_denoise"));
    let rep_mcp_call: Value =
        serde_json::from_str(disc[2]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();

    // CLI subcommand & compat entrypoint
    let rep_cli = run_cli_json(&[
        "cli",
        "photo-restore",
        "--input",
        &input.to_string_lossy(),
        "--output",
        &out_cli.to_string_lossy(),
        "--preset",
        "night_iso",
        "--json",
    ]);
    let rep_compat = run_cli_json(&[
        "photo-restore",
        "--input",
        &input.to_string_lossy(),
        "--output",
        &out_compat.to_string_lossy(),
        "--preset",
        "night_iso",
        "--json",
    ]);

    // MCP direct tools/call
    let rep_mcp_direct = call_mcp_restore(json!({
        "input_path": input.to_string_lossy(),
        "output_path": out_mcp_direct.to_string_lossy(),
        "preset": "night_iso"
    }))
    .expect("mcp direct succeeds");

    // Tauri IPC path
    let mut ipc_req = base_ipc_input(&input, &out_ipc);
    ipc_req.preset = Some("night_iso".to_string());
    let rep_ipc = call_ipc_restore(ipc_req).expect("ipc succeeds");

    // Verify exact byte-for-byte output & report parity across all 5 executions (3 distinct entrypoints)
    let bytes_cli = fs::read(&out_cli).unwrap();
    assert_eq!(bytes_cli, fs::read(&out_compat).unwrap());
    assert_eq!(bytes_cli, fs::read(&out_mcp_direct).unwrap());
    assert_eq!(bytes_cli, fs::read(&out_mcp_call).unwrap());
    assert_eq!(bytes_cli, fs::read(&out_ipc).unwrap());

    let norm_cli = strip_nondeterministic(&rep_cli);
    assert_eq!(norm_cli, strip_nondeterministic(&rep_compat));
    assert_eq!(norm_cli, strip_nondeterministic(&rep_mcp_direct));
    assert_eq!(norm_cli, strip_nondeterministic(&rep_mcp_call));
    // `serde_json` without `float_roundtrip` can differ by <= 1 ULP between JSON text and in-memory f64.
    assert_reports_equal(&rep_cli, &rep_ipc, "cli vs ipc");

    // CLI syntax error -> exit 2; runtime/validation error -> exit 1
    let bad_flag = run_cli(&["cli", "photo-restore", "--unknown-flag"]);
    assert_eq!(bad_flag.status.code(), Some(2));
    let missing_in = run_cli(&[
        "cli",
        "photo-restore",
        "--input",
        &tmp.join("does_not_exist.png").to_string_lossy(),
        "--output",
        &tmp.join("never.png").to_string_lossy(),
    ]);
    assert_eq!(missing_in.status.code(), Some(1));

    // list-ops catalog count == 150
    let ops = run_cli_json(&["cli", "list-ops", "--json"]);
    assert_eq!(ops["total_catalog_count"], 150);
    assert_eq!(ops["returned_count"], 150);

    tmp.assert_no_tmp_leftovers();
}

#[test]
fn s2_quality_metrics_presets_strength_formats_and_tiny_edges() {
    let tmp = TempDir::new("s2-quality");

    // 1. Noisy image -> measurable denoise
    let noisy_in = tmp.join("noisy.png");
    let noisy_out = tmp.join("noisy_out.png");
    let noisy_img = make_noisy_image(48, 36);
    write_png(&noisy_in, &noisy_img);
    let rep_n = call_mcp_restore(json!({
        "input_path": noisy_in.to_string_lossy(),
        "output_path": noisy_out.to_string_lossy(),
        "luma_denoise": 0.75,
        "chroma_denoise": 0.85,
        "dehaze": 0.0,
        "clarity": 0.0,
        "sharpen_amount": 0.0
    }))
    .expect("denoise ok");
    assert!(rep_n["luma_noise_reduction_score"].as_f64().unwrap() > 0.0);
    assert!(rep_n["chroma_noise_reduction_score"].as_f64().unwrap() > 0.0);
    assert!(rep_n["noise_reduction_db"].as_f64().unwrap() > 1.0);
    let noisy_dec = read_png(&noisy_out);
    assert!(hf_energy(&noisy_dec) < hf_energy(&noisy_img));

    // 2. Hazy image -> measurable contrast gain
    let hazy_in = tmp.join("hazy.png");
    let hazy_out = tmp.join("hazy_out.png");
    let hazy_img = make_hazy_image(56, 42);
    write_png(&hazy_in, &hazy_img);
    let rep_h = call_mcp_restore(json!({
        "input_path": hazy_in.to_string_lossy(),
        "output_path": hazy_out.to_string_lossy(),
        "luma_denoise": 0.0,
        "chroma_denoise": 0.0,
        "dehaze": 0.75,
        "clarity": 0.25,
        "sharpen_amount": 0.0
    }))
    .expect("dehaze ok");
    let mt = rep_h["mean_transmission"].as_f64().unwrap();
    assert!(mt > 0.0 && mt < 1.0, "unexpected mean_transmission={mt}");
    assert!(rep_h["dehaze_contrast_gain"].as_f64().unwrap() > 0.0);
    let hazy_dec = read_png(&hazy_out);
    assert!(luma_std(&hazy_dec) > luma_std(&hazy_img));

    // 3. Sharpen-only image -> positive sharpness_delta, noise_reduction_db == 0.0
    let edge_in = tmp.join("edge.png");
    let edge_out = tmp.join("edge_out.png");
    let edge_img = make_edge_image(40, 32);
    write_png(&edge_in, &edge_img);
    let rep_s = call_mcp_restore(json!({
        "input_path": edge_in.to_string_lossy(),
        "output_path": edge_out.to_string_lossy(),
        "luma_denoise": 0.0,
        "chroma_denoise": 0.0,
        "dehaze": 0.0,
        "clarity": 0.0,
        "sharpen_amount": 1.5,
        "sharpen_radius": 2.0,
        "sharpen_threshold": 0.005
    }))
    .expect("sharpen ok");
    assert!(
        rep_s["sharpness_delta"].as_f64().unwrap() > 0.0,
        "expected positive sharpness_delta, got {rep_s}"
    );
    assert_eq!(rep_s["noise_reduction_db"].as_f64().unwrap(), 0.0);
    let edge_dec = read_png(&edge_out);
    assert!(rms_sobel(&edge_dec) > rms_sobel(&edge_img));

    // 4. All 6 presets + preset override with explicit 0.0 + omitted defaults
    for preset in [
        "night_iso",
        "portrait_skin",
        "haze_backlight",
        "arch_sharp",
        "product_macro",
        "film_clean",
    ] {
        let out = tmp.join(format!("preset_{preset}.png"));
        let rep = call_mcp_restore(json!({
            "input_path": hazy_in.to_string_lossy(),
            "output_path": out.to_string_lossy(),
            "preset": preset
        }))
        .unwrap_or_else(|e| panic!("preset {preset} failed: {e}"));
        assert_eq!(rep["applied_preset"].as_str(), Some(preset));
        assert!(rep["mean_abs_delta_rgb"].as_f64().unwrap() > 0.0);
    }

    let out_override = tmp.join("preset_override.png");
    let rep_ov = call_mcp_restore(json!({
        "input_path": noisy_in.to_string_lossy(),
        "output_path": out_override.to_string_lossy(),
        "preset": "night_iso",
        "luma_denoise": 0.0,
        "chroma_denoise": 0.0
    }))
    .expect("preset override ok");
    assert_eq!(rep_ov["applied_preset"].as_str(), Some("night_iso"));
    assert_eq!(rep_ov["luma_noise_reduction_score"].as_f64().unwrap(), 0.0);
    assert_eq!(
        rep_ov["chroma_noise_reduction_score"].as_f64().unwrap(),
        0.0
    );
    assert_eq!(rep_ov["noise_reduction_db"].as_f64().unwrap(), 0.0);

    let out_def = tmp.join("default_params.png");
    let rep_def = call_mcp_restore(json!({
        "input_path": noisy_in.to_string_lossy(),
        "output_path": out_def.to_string_lossy()
    }))
    .expect("defaults ok");
    assert!(rep_def["applied_preset"].is_null());

    // 5. Strength 0.0 / 0.5 / 1.0 linear blend + lossy strength=0.0 metrics == 0.0
    let out_s0 = tmp.join("s0.png");
    let out_s05 = tmp.join("s05.png");
    let out_s1 = tmp.join("s1.png");
    let rep_s0 = call_mcp_restore(json!({
        "input_path": noisy_in.to_string_lossy(),
        "output_path": out_s0.to_string_lossy(),
        "preset": "night_iso",
        "strength": 0.0
    }))
    .unwrap();
    let rep_s05 = call_mcp_restore(json!({
        "input_path": noisy_in.to_string_lossy(),
        "output_path": out_s05.to_string_lossy(),
        "preset": "night_iso",
        "strength": 0.5
    }))
    .unwrap();
    let rep_s1 = call_mcp_restore(json!({
        "input_path": noisy_in.to_string_lossy(),
        "output_path": out_s1.to_string_lossy(),
        "preset": "night_iso",
        "strength": 1.0
    }))
    .unwrap();
    assert_eq!(read_png(&out_s0).as_raw(), noisy_img.as_raw());
    assert_eq!(rep_s0["mean_abs_delta_rgb"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_s0["noise_reduction_db"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_s0["sharpness_delta"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_s0["dehaze_contrast_gain"].as_f64().unwrap(), 0.0);

    let d05 = rep_s05["mean_abs_delta_rgb"].as_f64().unwrap();
    let d1 = rep_s1["mean_abs_delta_rgb"].as_f64().unwrap();
    assert!(d1 > 0.0);
    assert!((d05 - d1 * 0.5).abs() <= 1.0, "d05={d05}, d1={d1}");

    let img_s0 = read_png(&out_s0);
    let img_s05 = read_png(&out_s05);
    let img_s1 = read_png(&out_s1);
    for (p0, (p05, p1)) in img_s0.pixels().zip(img_s05.pixels().zip(img_s1.pixels())) {
        for c in 0..3 {
            let expect = (f64::from(p0[c]) * 0.5 + f64::from(p1[c]) * 0.5).round() as i32;
            assert!(
                (i32::from(p05[c]) - expect).abs() <= 1,
                "blend mismatch ch={c}: got {}, expect {}",
                p05[c],
                expect
            );
        }
        assert_eq!(p05[3], p0[3]);
    }

    // 6. Multi-format roundtrip: JPEG (white matting), WebP (lossless straight alpha), AVIF
    let trans_in = tmp.join("trans_fmt.png");
    let mut trans_img = make_noisy_image(32, 24);
    for y in 0..24 {
        for x in 0..8 {
            // Pure red hidden RGB at alpha=0 must flatten to near-white in JPEG and stay exact in WebP.
            trans_img.put_pixel(x, y, Rgba([255, 0, 0, 0]));
        }
    }
    write_png(&trans_in, &trans_img);

    let out_jpg_s0 = tmp.join("out_s0.jpg");
    let rep_jpg = call_mcp_restore(json!({
        "input_path": trans_in.to_string_lossy(),
        "output_path": out_jpg_s0.to_string_lossy(),
        "preset": "night_iso",
        "strength": 0.0,
        "output_format": "jpeg",
        "quality": 95
    }))
    .expect("jpeg ok");
    assert_eq!(rep_jpg["alpha_preserved"], false);
    assert_eq!(rep_jpg["output_format"], "jpeg");
    assert_eq!(rep_jpg["noise_reduction_db"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_jpg["mean_abs_delta_rgb"].as_f64().unwrap(), 0.0);
    let jpg_dec = ImageReader::open(&out_jpg_s0)
        .unwrap()
        .with_guessed_format()
        .unwrap()
        .decode()
        .unwrap()
        .to_rgba8();
    let corner = jpg_dec.get_pixel(2, 2);
    assert!(
        corner[0] > 240 && corner[1] > 240 && corner[2] > 240,
        "expected white matte on transparent red, got {corner:?}"
    );
    // JPEG input -> PNG output
    let out_from_jpg = tmp.join("from_jpg.png");
    let rep_fj = call_mcp_restore(json!({
        "input_path": out_jpg_s0.to_string_lossy(),
        "output_path": out_from_jpg.to_string_lossy(),
        "preset": "film_clean"
    }))
    .expect("jpg->png ok");
    assert_eq!(rep_fj["input_format"], "jpeg");
    assert_eq!(rep_fj["output_format"], "png");

    // WebP lossless roundtrip preserves exact alpha + hidden RGB
    let out_webp = tmp.join("out.webp");
    let rep_webp = call_mcp_restore(json!({
        "input_path": trans_in.to_string_lossy(),
        "output_path": out_webp.to_string_lossy(),
        "preset": "night_iso",
        "output_format": "webp"
    }))
    .expect("webp ok");
    assert_eq!(rep_webp["alpha_preserved"], true);
    let webp_dec = ImageReader::open(&out_webp)
        .unwrap()
        .with_guessed_format()
        .unwrap()
        .decode()
        .unwrap()
        .to_rgba8();
    assert_eq!(webp_dec.get_pixel(2, 2), &Rgba([255, 0, 0, 0]));
    // WebP input -> WebP output
    let out_webp2 = tmp.join("out2.webp");
    let rep_webp2 = call_mcp_restore(json!({
        "input_path": out_webp.to_string_lossy(),
        "output_path": out_webp2.to_string_lossy(),
        "strength": 0.5
    }))
    .expect("webp->webp ok");
    assert_eq!(rep_webp2["input_format"], "webp");

    // AVIF encode/decode roundtrip
    let avif_in = tmp.join("in.avif");
    let avif_out = tmp.join("out.avif");
    let avif_src = make_noisy_image(32, 24);
    let avif_bytes = encode_avif_rgba8(32, 24, avif_src.as_raw(), 85, 8).expect("encode avif");
    fs::write(&avif_in, avif_bytes).unwrap();
    let rep_avif = call_mcp_restore(json!({
        "input_path": avif_in.to_string_lossy(),
        "output_path": avif_out.to_string_lossy(),
        "preset": "portrait_skin",
        "output_format": "avif",
        "quality": 80,
        "speed": 8
    }))
    .expect("avif ok");
    assert_eq!(rep_avif["input_format"], "avif");
    assert_eq!(rep_avif["output_format"], "avif");
    assert_eq!(rep_avif["alpha_preserved"], true);
    let out_avif_bytes = fs::read(&avif_out).unwrap();
    assert!(is_avif_bytes(&out_avif_bytes));
    let avif_dec = decode_avif_bytes(&out_avif_bytes).expect("decode avif output");
    assert_eq!(avif_dec.dimensions(), (32, 24));

    // 7. Tiny 1x1 and all-transparent edge cases (no NaN / Inf / -0.0)
    let tiny_in = tmp.join("tiny_1x1.png");
    let tiny_out = tmp.join("tiny_out.png");
    let mut tiny = RgbaImage::new(1, 1);
    tiny.put_pixel(0, 0, Rgba([100, 120, 140, 255]));
    write_png(&tiny_in, &tiny);
    let rep_tiny = call_mcp_restore(json!({
        "input_path": tiny_in.to_string_lossy(),
        "output_path": tiny_out.to_string_lossy(),
        "preset": "night_iso"
    }))
    .expect("1x1 ok");
    for k in [
        "luma_noise_reduction_score",
        "chroma_noise_reduction_score",
        "noise_reduction_db",
        "sharpness_delta",
        "dehaze_contrast_gain",
        "mean_abs_delta_rgb",
        "mean_transmission",
    ] {
        assert_no_neg_zero(rep_tiny[k].as_f64().unwrap(), k);
    }
    assert_eq!(rep_tiny["noise_reduction_db"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_tiny["sharpness_delta"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_tiny["dehaze_contrast_gain"].as_f64().unwrap(), 0.0);

    let all_zero_in = tmp.join("all_zero_alpha.png");
    let all_zero_out = tmp.join("all_zero_out.png");
    let mut az = RgbaImage::new(16, 16);
    for px in az.pixels_mut() {
        *px = Rgba([12, 34, 56, 0]);
    }
    write_png(&all_zero_in, &az);
    let rep_az = call_mcp_restore(json!({
        "input_path": all_zero_in.to_string_lossy(),
        "output_path": all_zero_out.to_string_lossy(),
        "preset": "haze_backlight"
    }))
    .expect("all transparent ok");
    assert_eq!(rep_az["active_pixels"], 0);
    assert_eq!(rep_az["transparent_pixels"], 256);
    assert_eq!(rep_az["noise_reduction_db"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_az["sharpness_delta"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_az["dehaze_contrast_gain"].as_f64().unwrap(), 0.0);
    assert_eq!(rep_az["mean_transmission"].as_f64().unwrap(), 1.0);
    assert_eq!(read_png(&all_zero_out).as_raw(), az.as_raw());

    tmp.assert_no_tmp_leftovers();
}

#[test]
fn s3_transparent_png_straight_alpha_preservation() {
    let tmp = TempDir::new("s3-alpha");
    let input = tmp.join("alpha.png");
    let output = tmp.join("alpha_out.png");
    let img = make_transparent_fixture(36, 28);
    write_png(&input, &img);

    let expected_active = img.pixels().filter(|p| p[3] > 0).count() as u64;
    let expected_transparent = img.pixels().filter(|p| p[3] < 255).count() as u64;
    let expected_semi = img.pixels().filter(|p| p[3] == 128).count() as u64;
    assert!(expected_semi > 0);
    // Sanity: semi-transparent pixels contribute to both active and transparent.
    assert_eq!(
        expected_active + expected_transparent,
        36_u64 * 28_u64 + expected_semi
    );

    let rep = call_mcp_restore(json!({
        "input_path": input.to_string_lossy(),
        "output_path": output.to_string_lossy(),
        "preset": "night_iso"
    }))
    .expect("alpha restore ok");

    assert_eq!(rep["alpha_preserved"], true);
    assert_eq!(rep["active_pixels"].as_u64(), Some(expected_active));
    assert_eq!(
        rep["transparent_pixels"].as_u64(),
        Some(expected_transparent)
    );

    let out_img = read_png(&output);
    assert_eq!(out_img.dimensions(), img.dimensions());
    for (p_in, p_out) in img.pixels().zip(out_img.pixels()) {
        assert_eq!(p_out[3], p_in[3], "alpha must stay bit-exact");
        if p_in[3] == 0 {
            assert_eq!(
                p_out.0, p_in.0,
                "hidden RGB of alpha==0 must stay bit-exact"
            );
        }
    }

    tmp.assert_no_tmp_leftovers();
}

#[test]
fn s4_safety_rejections_preserve_existing_files_and_leave_zero_tmp() {
    let tmp = TempDir::new("s4-safety");
    let valid_in = tmp.join("valid.png");
    let valid_img = make_noisy_image(24, 24);
    write_png(&valid_in, &valid_img);

    let sentinel = tmp.join("existing.png");
    let sentinel_bytes = b"SENTINEL-EXISTING-BYTES-DO-NOT-CORRUPT".to_vec();
    fs::write(&sentinel, &sentinel_bytes).unwrap();

    let sub_dir = tmp.join("subdir");
    fs::create_dir(&sub_dir).unwrap();

    // Unsupported extension, disguised SVG, corrupt PNG, magic-byte mismatches, oversized IHDR
    let txt_in = tmp.join("note.txt");
    fs::write(&txt_in, b"not an image").unwrap();
    let svg_in = tmp.join("fake.png");
    fs::write(&svg_in, b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").unwrap();
    let corrupt_png = tmp.join("corrupt.png");
    fs::write(&corrupt_png, b"\x89PNG\r\n\x1a\nGARBAGE").unwrap();
    let bad_avif = tmp.join("bad.avif");
    fs::write(&bad_avif, b"not avif bytes").unwrap();
    let oversized_png = tmp.join("huge.png");
    fs::write(&oversized_png, make_oversized_png_header(5000, 5000)).unwrap();

    // Extension vs magic mismatches (.png with JPEG, .jpg with PNG, .webp with PNG, .avif with PNG)
    let png_holding_jpg = tmp.join("mismatch_jpg_as.png");
    {
        let mut buf = Vec::new();
        let rgb = DynamicImage::ImageRgba8(valid_img.clone()).to_rgb8();
        JpegEncoder::new_with_quality(&mut Cursor::new(&mut buf), 80)
            .encode_image(&rgb)
            .unwrap();
        fs::write(&png_holding_jpg, buf).unwrap();
    }
    let valid_png_bytes = fs::read(&valid_in).unwrap();
    let jpg_holding_png = tmp.join("mismatch_png_as.jpg");
    fs::write(&jpg_holding_png, &valid_png_bytes).unwrap();
    let webp_holding_png = tmp.join("mismatch_png_as.webp");
    fs::write(&webp_holding_png, &valid_png_bytes).unwrap();
    let avif_holding_png = tmp.join("mismatch_png_as.avif");
    fs::write(&avif_holding_png, &valid_png_bytes).unwrap();

    let traversal_in = tmp.join("sub/../valid.png");
    let traversal_out = tmp.join("sub/../out.png");

    // Input rejection cases via MCP + sentinel overwrite=true protection
    let bad_inputs = [
        tmp.join("missing.png"),
        PathBuf::from(""),
        PathBuf::from("   "),
        traversal_in,
        sub_dir.clone(),
        txt_in,
        svg_in,
        corrupt_png,
        bad_avif,
        oversized_png,
        png_holding_jpg,
        jpg_holding_png,
        webp_holding_png,
        avif_holding_png,
    ];
    for bad in &bad_inputs {
        let res = call_mcp_restore(json!({
            "input_path": bad.to_string_lossy(),
            "output_path": sentinel.to_string_lossy(),
            "overwrite": true
        }));
        assert!(
            res.is_err(),
            "expected error for bad input {}",
            bad.display()
        );
        assert_eq!(fs::read(&sentinel).unwrap(), sentinel_bytes);
    }

    // Unix symlink & hardlink rejections
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let sym_in = tmp.join("sym_in.png");
        symlink(&valid_in, &sym_in).unwrap();
        assert!(call_mcp_restore(json!({
            "input_path": sym_in.to_string_lossy(),
            "output_path": tmp.join("out_from_sym.png").to_string_lossy()
        }))
        .is_err());

        let sym_out = tmp.join("sym_out.png");
        symlink(&sentinel, &sym_out).unwrap();
        assert!(call_mcp_restore(json!({
            "input_path": valid_in.to_string_lossy(),
            "output_path": sym_out.to_string_lossy(),
            "overwrite": true
        }))
        .is_err());
        assert_eq!(fs::read(&sentinel).unwrap(), sentinel_bytes);

        let dangling_out = tmp.join("dangling_out.png");
        symlink(tmp.join("nonexistent_target.png"), &dangling_out).unwrap();
        assert!(call_mcp_restore(json!({
            "input_path": valid_in.to_string_lossy(),
            "output_path": dangling_out.to_string_lossy(),
            "overwrite": true
        }))
        .is_err());

        let hardlink_out = tmp.join("hardlink_out.png");
        fs::hard_link(&valid_in, &hardlink_out).unwrap();
        assert!(call_mcp_restore(json!({
            "input_path": valid_in.to_string_lossy(),
            "output_path": hardlink_out.to_string_lossy(),
            "overwrite": true
        }))
        .is_err());
        assert_eq!(fs::read(&valid_in).unwrap(), valid_png_bytes);
    }

    // Output path rejections (empty, whitespace, traversal, bad ext, format mismatch, missing parent, dir, same file, !overwrite)
    for args in [
        json!({"input_path": valid_in.to_string_lossy(), "output_path": ""}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": "  "}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": traversal_out.to_string_lossy()}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": tmp.join("bad.txt").to_string_lossy()}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": tmp.join("mismatch.png").to_string_lossy(), "output_format": "webp"}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": tmp.join("no_parent/out.png").to_string_lossy()}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sub_dir.to_string_lossy(), "overwrite": true}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": valid_in.to_string_lossy(), "overwrite": true}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": false}),
    ] {
        assert!(
            call_mcp_restore(args.clone()).is_err(),
            "expected reject: {args}"
        );
    }
    assert_eq!(fs::read(&sentinel).unwrap(), sentinel_bytes);
    assert_eq!(fs::read(&valid_in).unwrap(), valid_png_bytes);

    // Parameter rejections (even with strength=0.0!)
    for bad_args in [
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "unknown_key": 1}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "preset": "NIGHT_ISO"}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "preset": "bogus", "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "luma_denoise": 1.5, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "chroma_denoise": -0.1, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "patch_radius": 4, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "search_radius": 1, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "dehaze": 1.1, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "clarity": -1.2, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "sharpen_amount": 2.5, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "sharpen_radius": 0.2, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "sharpen_threshold": 0.5, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "strength": 1.2}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "quality": 0, "strength": 0.0}),
        json!({"input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": true, "speed": 11, "strength": 0.0}),
    ] {
        assert!(
            call_mcp_restore(bad_args.clone()).is_err(),
            "expected param reject: {bad_args}"
        );
        assert_eq!(fs::read(&sentinel).unwrap(), sentinel_bytes);
    }

    // IPC rejects non-finite f64, empty paths, and preserves sentinel
    let mut ipc_nan = base_ipc_input(&valid_in, &sentinel);
    ipc_nan.overwrite = Some(true);
    ipc_nan.luma_denoise = Some(f64::NAN);
    ipc_nan.strength = Some(0.0);
    assert!(call_ipc_restore(ipc_nan).is_err());
    assert_eq!(fs::read(&sentinel).unwrap(), sentinel_bytes);

    let ipc_empty = base_ipc_input(Path::new("   "), &tmp.join("never.png"));
    assert!(call_ipc_restore(ipc_empty).is_err());

    // CLI rejects non-finite values with exit code 2
    let cli_nan = run_cli(&[
        "cli",
        "photo-restore",
        "--input",
        &valid_in.to_string_lossy(),
        "--output",
        &sentinel.to_string_lossy(),
        "--luma-denoise",
        "NaN",
        "--overwrite",
    ]);
    assert_eq!(cli_nan.status.code(), Some(2));
    assert_eq!(fs::read(&sentinel).unwrap(), sentinel_bytes);

    tmp.assert_no_tmp_leftovers();
}
