//! E2E scenario tests for Issue #1277: Content-Aware Fill / object removal
//! across CLI (`shitateya cli content-aware-fill` & `shitateya content-aware-fill`)
//! and MCP (`content_aware_fill_image`, catalog 147 / full 150).
//!
//! Reference scenario: `docs/system/scenarios/content-aware-fill-e2e-1277.md`

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageBuffer, Rgba, RgbaImage};
use serde_json::{json, Value};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya-cfill-1277-{label}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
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

fn bin_path() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_shitateya"))
}

fn run_shitateya(args: &[&str]) -> Output {
    Command::new(bin_path())
        .args(args)
        .output()
        .expect("spawn shitateya")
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
            writeln!(stdin, "{}", serde_json::to_string(req).unwrap()).unwrap();
        }
        stdin.flush().unwrap();
    }
    drop(child.stdin.take());

    let stdout = child.stdout.take().expect("stdout");
    let reader = BufReader::new(stdout);
    let mut responses = Vec::new();
    for line in reader.lines() {
        let line = line.expect("read mcp line");
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            responses.push(serde_json::from_str(trimmed).expect("parse mcp json"));
        }
    }
    let status = child.wait().expect("wait mcp");
    assert!(status.success(), "mcp exited with {status:?}");
    responses
}

/// Generates a deterministic 64x48 clean background with horizontal stripe structure,
/// plus a degraded version containing a red obstacle block and an adjacent magenta logo.
fn build_fixture_images(protected_color: [u8; 4]) -> (RgbaImage, RgbaImage, Vec<u8>, Vec<u8>) {
    let w = 64_u32;
    let h = 48_u32;
    let mut clean: RgbaImage = ImageBuffer::new(w, h);
    let mut degraded: RgbaImage = ImageBuffer::new(w, h);
    let mut fill_mask = vec![0_u8; (w * h) as usize];
    let mut ex_mask = vec![0_u8; (w * h) as usize];

    for y in 0..h {
        for x in 0..w {
            let stripe = if (22..=25).contains(&y) {
                52_i32
            } else {
                0_i32
            };
            let r = (36 + (x as i32) / 3 + stripe).clamp(0, 255) as u8;
            let g = (84 + (y as i32) / 2 + stripe).clamp(0, 255) as u8;
            let b = (138 + stripe).clamp(0, 255) as u8;
            let bg = Rgba([r, g, b, 255]);
            clean.put_pixel(x, y, bg);
            degraded.put_pixel(x, y, bg);

            // Red obstacle (fill target): x=26..38, y=18..30
            if (26..38).contains(&x) && (18..30).contains(&y) {
                degraded.put_pixel(x, y, Rgba([230, 30, 30, 255]));
                fill_mask[(y * w + x) as usize] = 255;
            }
            // Protected logo (exclusion target) 1px adjacent to the right edge of the obstacle
            if (39..49).contains(&x) && (18..30).contains(&y) {
                let p = Rgba(protected_color);
                clean.put_pixel(x, y, p);
                degraded.put_pixel(x, y, p);
                ex_mask[(y * w + x) as usize] = 255;
            }
        }
    }
    (clean, degraded, fill_mask, ex_mask)
}

fn build_combined_mask_png(w: u32, h: u32, fill: &[u8], ex: &[u8]) -> RgbaImage {
    let mut img: RgbaImage = ImageBuffer::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) as usize;
            let px = if fill[i] > 0 {
                Rgba([255, 0, 0, 255])
            } else if ex[i] > 0 {
                Rgba([0, 255, 0, 255])
            } else {
                Rgba([0, 0, 0, 0])
            };
            img.put_pixel(x, y, px);
        }
    }
    img
}

fn masked_rmse_and_psnr(candidate: &RgbaImage, truth: &RgbaImage, fill_mask: &[u8]) -> (f64, f64) {
    let (w, h) = truth.dimensions();
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for y in 0..h {
        for x in 0..w {
            if fill_mask[(y * w + x) as usize] == 0 {
                continue;
            }
            let a = candidate.get_pixel(x, y).0;
            let b = truth.get_pixel(x, y).0;
            for c in 0..3 {
                let d = f64::from(a[c]) - f64::from(b[c]);
                sum_sq += d * d;
                count += 1;
            }
        }
    }
    let mse = sum_sq / (count.max(1) as f64);
    let rmse = mse.sqrt();
    let psnr = if mse <= 1e-12 {
        99.0
    } else {
        (10.0 * ((255.0 * 255.0) / mse).log10()).min(99.0)
    };
    (rmse, psnr)
}

fn count_residual_red(candidate: &RgbaImage, fill_mask: &[u8]) -> usize {
    let (w, h) = candidate.dimensions();
    let mut bad = 0_usize;
    for y in 0..h {
        for x in 0..w {
            if fill_mask[(y * w + x) as usize] == 0 {
                continue;
            }
            let [r, g, b, _] = candidate.get_pixel(x, y).0;
            if r >= 180 && g <= 80 && b <= 80 {
                bad += 1;
            }
        }
    }
    bad
}

fn assert_outside_bit_exact(output: &RgbaImage, input: &RgbaImage, fill_mask: &[u8]) {
    let (w, h) = input.dimensions();
    for y in 0..h {
        for x in 0..w {
            if fill_mask[(y * w + x) as usize] == 0 {
                assert_eq!(
                    output.get_pixel(x, y).0,
                    input.get_pixel(x, y).0,
                    "pixel outside fill_mask modified at ({x}, {y})"
                );
            }
        }
    }
}

fn count_tmp_residuals(dir: &Path) -> usize {
    fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().contains("shitateya-cfill"))
        .count()
}

#[test]
fn s2_cli_and_compat_entry_fill_quality_exclusion_invariance_and_determinism() {
    let dir = TempDir::new("cli-ok");
    let (clean, degraded_a, fill_mask, ex_mask) = build_fixture_images([240, 20, 200, 255]);
    let (_, degraded_b, _, _) = build_fixture_images([20, 220, 235, 255]);

    let in_a = dir.join("in_a.png");
    let in_b = dir.join("in_b.png");
    let mask_png = dir.join("mask_rg.png");
    let out_1 = dir.join("out_1.png");
    let out_2 = dir.join("out_2.png");
    let out_b = dir.join("out_b.png");
    let out_rect = dir.join("out_rect.png");

    degraded_a.save(&in_a).unwrap();
    degraded_b.save(&in_b).unwrap();
    build_combined_mask_png(64, 48, &fill_mask, &ex_mask)
        .save(&mask_png)
        .unwrap();

    // 1. CLI subcommand with --json
    let res1 = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_a.to_str().unwrap(),
        "--output",
        out_1.to_str().unwrap(),
        "--fill-mask",
        mask_png.to_str().unwrap(),
        "--patch-radius",
        "3",
        "--search-radius",
        "24",
        "--color-adaptation",
        "0.35",
        "--feather",
        "1",
        "--seed",
        "42",
        "--json",
    ]);
    assert_eq!(
        res1.status.code(),
        Some(0),
        "cli failed: stderr={}",
        String::from_utf8_lossy(&res1.stderr)
    );
    let json1: Value = serde_json::from_slice(&res1.stdout).expect("json stdout");
    assert_eq!(json1["width"], 64);
    assert_eq!(json1["height"], 48);
    assert_eq!(json1["filled_pixels"], 144);
    assert_eq!(json1["excluded_pixels"], 120);
    assert!(json1["iterations"].as_u64().unwrap() >= 1);
    assert!(json1["candidate_patches"].as_u64().unwrap() >= 1);

    let img_out1 = image::open(&out_1).unwrap().to_rgba8();
    assert_outside_bit_exact(&img_out1, &degraded_a, &fill_mask);
    assert_eq!(count_residual_red(&img_out1, &fill_mask), 0);

    let (base_rmse, base_psnr) = masked_rmse_and_psnr(&degraded_a, &clean, &fill_mask);
    let (out_rmse, out_psnr) = masked_rmse_and_psnr(&img_out1, &clean, &fill_mask);
    assert!(
        out_rmse <= base_rmse * 0.5,
        "RMSE did not improve by >=50%: base={base_rmse:.2}, out={out_rmse:.2}"
    );
    assert!(
        out_psnr - base_psnr >= 6.0,
        "PSNR did not improve by >=6dB: base={base_psnr:.2}, out={out_psnr:.2}"
    );

    // 2. Top-level compatibility entrypoint `shitateya content-aware-fill` & determinism
    let res2 = run_shitateya(&[
        "content-aware-fill",
        "--input",
        in_a.to_str().unwrap(),
        "--output",
        out_2.to_str().unwrap(),
        "--fill-mask",
        mask_png.to_str().unwrap(),
        "--patch-radius",
        "3",
        "--search-radius",
        "24",
        "--color-adaptation",
        "0.35",
        "--feather",
        "1",
        "--seed",
        "42",
    ]);
    assert_eq!(res2.status.code(), Some(0));
    let img_out2 = image::open(&out_2).unwrap().to_rgba8();
    assert_eq!(img_out1.as_raw(), img_out2.as_raw(), "determinism violated");

    // 3. Exclusion perturbation invariance: changing protected logo color must not alter filled pixels
    let res_b = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_b.to_str().unwrap(),
        "--output",
        out_b.to_str().unwrap(),
        "--fill-mask",
        mask_png.to_str().unwrap(),
        "--patch-radius",
        "3",
        "--search-radius",
        "24",
        "--color-adaptation",
        "0.35",
        "--feather",
        "1",
        "--seed",
        "42",
    ]);
    assert_eq!(res_b.status.code(), Some(0));
    let img_out_b = image::open(&out_b).unwrap().to_rgba8();
    for y in 0..48_u32 {
        for x in 0..64_u32 {
            if fill_mask[(y * 64 + x) as usize] > 0 {
                assert_eq!(
                    img_out1.get_pixel(x, y).0,
                    img_out_b.get_pixel(x, y).0,
                    "exclusion color leaked into filled pixel ({x}, {y})"
                );
            }
        }
    }

    // 4. Rect-only mode produces exact same output when rects match the mask
    let res_rect = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_a.to_str().unwrap(),
        "--output",
        out_rect.to_str().unwrap(),
        "--fill-rect",
        "26,18,12,12",
        "--exclude-rect",
        "39,18,10,12",
        "--patch-radius",
        "3",
        "--search-radius",
        "24",
        "--color-adaptation",
        "0.35",
        "--feather",
        "1",
        "--seed",
        "42",
    ]);
    assert_eq!(res_rect.status.code(), Some(0));
    let img_rect = image::open(&out_rect).unwrap().to_rgba8();
    assert_eq!(img_out1.as_raw(), img_rect.as_raw());
    assert_eq!(count_tmp_residuals(&dir.path), 0);
}

#[test]
fn s3_mcp_tool_discovery_schema_validation_and_e2e_output() {
    let dir = TempDir::new("mcp-e2e");
    let (clean, mut degraded, fill_mask, ex_mask) = build_fixture_images([240, 20, 200, 255]);
    // Include Straight Alpha with hidden RGB on a non-masked pixel to verify preservation
    degraded.put_pixel(1, 1, Rgba([123, 45, 67, 0]));
    clean.dimensions();

    let in_png = dir.join("input.png");
    let mask_png = dir.join("mask.png");
    let out_png = dir.join("mcp_out.png");
    let existing_png = dir.join("existing.png");
    let alpha_mask_png = dir.join("alpha_only.png");
    let bad_png = dir.join("corrupt.png");

    degraded.save(&in_png).unwrap();
    build_combined_mask_png(64, 48, &fill_mask, &ex_mask)
        .save(&mask_png)
        .unwrap();
    fs::write(&existing_png, b"KEEP-ME-INTACT").unwrap();
    fs::write(&bad_png, b"not a valid png").unwrap();
    fs::create_dir(dir.join("dir_out")).unwrap();

    // Black-foreground + white-hidden-RGB transparent-background alpha-only mask test
    let mut alpha_only: RgbaImage = ImageBuffer::new(64, 48);
    for y in 0..48_u32 {
        for x in 0..64_u32 {
            let px = if fill_mask[(y * 64 + x) as usize] > 0 {
                Rgba([0, 0, 0, 255])
            } else {
                Rgba([255, 255, 255, 0])
            };
            alpha_only.put_pixel(x, y, px);
        }
    }
    alpha_only.save(&alpha_mask_png).unwrap();

    let out_alpha = dir.join("alpha_out.png");

    // 1. Compact mode hides content_aware_fill_image from tools/list, yet exposes it via search/describe/call_tool
    let compact_resps = mcp_roundtrip(
        &[],
        &[
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "search_tools", "arguments": { "query": "content_aware_fill" } } }),
            json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "describe_tool", "arguments": { "name": "content_aware_fill_image" } } }),
            json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "call_tool",
                    "arguments": {
                        "name": "content_aware_fill_image",
                        "arguments": {
                            "input_path": in_png.to_str().unwrap(),
                            "output_path": out_png.to_str().unwrap(),
                            "fill_mask_path": mask_png.to_str().unwrap(),
                            "patch_radius": 3,
                            "search_radius": 24,
                            "color_adaptation": 0.35,
                            "feather_px": 1,
                            "seed": 7
                        }
                    }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "content_aware_fill_image",
                    "arguments": {
                        "input_path": in_png.to_str().unwrap(),
                        "output_path": out_alpha.to_str().unwrap(),
                        "fill_mask_path": alpha_mask_png.to_str().unwrap(),
                        "patch_radius": 3,
                        "search_radius": 24,
                        "seed": 7
                    }
                }
            }),
            // Error cases via direct MCP call
            json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": existing_png.to_str().unwrap(), "fill_rects": [{"x":26,"y":18,"width":12,"height":12}] } } }),
            json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": in_png.to_str().unwrap(), "overwrite": true, "fill_rects": [{"x":26,"y":18,"width":12,"height":12}] } } }),
            json!({ "jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": bad_png.to_str().unwrap(), "output_path": dir.join("bad_out.png").to_str().unwrap(), "fill_rects": [{"x":1,"y":1,"width":2,"height":2}] } } }),
            json!({ "jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": dir.join("unknown.png").to_str().unwrap(), "unknown_flag": true } } }),
            json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": dir.join("oob.png").to_str().unwrap(), "fill_rects": [{"x":60,"y":40,"width":10,"height":10}] } } }),
            json!({ "jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": dir.join("empty.png").to_str().unwrap() } } }),
            json!({ "jsonrpc": "2.0", "id": 12, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": dir.join("full.png").to_str().unwrap(), "fill_rects": [{"x":0,"y":0,"width":64,"height":48}] } } }),
            json!({ "jsonrpc": "2.0", "id": 13, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": dir.join("maxiter.png").to_str().unwrap(), "fill_rects": [{"x":26,"y":18,"width":12,"height":12}], "max_iterations": 1 } } }),
            json!({ "jsonrpc": "2.0", "id": 14, "method": "tools/call", "params": { "name": "content_aware_fill_image", "arguments": { "input_path": in_png.to_str().unwrap(), "output_path": dir.join("dir_out").to_str().unwrap(), "fill_rects": [{"x":26,"y":18,"width":12,"height":12}] } } }),
        ],
    );

    let list_tools = compact_resps[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(list_tools.len(), 10);
    assert!(!list_tools
        .iter()
        .any(|t| t["name"] == "content_aware_fill_image"));

    let search_txt = compact_resps[1]["result"]["content"][0]["text"]
        .as_str()
        .unwrap();
    let search_val: Value = serde_json::from_str(search_txt).unwrap();
    assert!(search_val["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "content_aware_fill_image"));

    let desc_txt = compact_resps[2]["result"]["content"][0]["text"]
        .as_str()
        .unwrap();
    assert!(desc_txt.contains("content_aware_fill_image"));

    // Successful call_tool result & straight-alpha preservation
    let call_txt = compact_resps[3]["result"]["content"][0]["text"]
        .as_str()
        .unwrap();
    let call_val: Value = serde_json::from_str(call_txt).unwrap();
    assert_eq!(call_val["filled_pixels"], 144);
    assert_eq!(call_val["excluded_pixels"], 120);

    let mcp_out = image::open(&out_png).unwrap().to_rgba8();
    assert_outside_bit_exact(&mcp_out, &degraded, &fill_mask);
    assert_eq!(mcp_out.get_pixel(1, 1).0, [123, 45, 67, 0]);
    assert_eq!(count_residual_red(&mcp_out, &fill_mask), 0);
    let (base_rmse, base_psnr) = masked_rmse_and_psnr(&degraded, &clean, &fill_mask);
    let (out_rmse, out_psnr) = masked_rmse_and_psnr(&mcp_out, &clean, &fill_mask);
    assert!(out_rmse <= base_rmse * 0.5);
    assert!(out_psnr - base_psnr >= 6.0);

    // Alpha-only black-foreground mask worked
    assert!(out_alpha.exists());
    let alpha_out = image::open(&out_alpha).unwrap().to_rgba8();
    assert_eq!(count_residual_red(&alpha_out, &fill_mask), 0);

    // All error responses rejected cleanly without destroying existing files or leaving tmp files
    for resp in &compact_resps[5..] {
        assert_eq!(
            resp["result"]["isError"], true,
            "expected error for response {resp}"
        );
    }
    assert_eq!(fs::read(&existing_png).unwrap(), b"KEEP-ME-INTACT");
    assert_eq!(count_tmp_residuals(&dir.path), 0);
}

#[cfg(unix)]
#[test]
fn s2_cli_rejects_symlink_same_path_existing_dir_and_missing_parent() {
    let dir = TempDir::new("cli-safety");
    let (_, degraded, _, _) = build_fixture_images([240, 20, 200, 255]);
    let in_png = dir.join("orig.png");
    degraded.save(&in_png).unwrap();

    let link_png = dir.join("orig_link.png");
    std::os::unix::fs::symlink(&in_png, &link_png).unwrap();
    let sub_dir = dir.join("existing_dir");
    fs::create_dir(&sub_dir).unwrap();

    let same_link = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_png.to_str().unwrap(),
        "--output",
        link_png.to_str().unwrap(),
        "--overwrite",
        "--fill-rect",
        "26,18,12,12",
    ]);
    assert_ne!(same_link.status.code(), Some(0));

    let dir_out = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_png.to_str().unwrap(),
        "--output",
        sub_dir.to_str().unwrap(),
        "--fill-rect",
        "26,18,12,12",
    ]);
    assert_ne!(dir_out.status.code(), Some(0));

    let missing_parent = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_png.to_str().unwrap(),
        "--output",
        dir.join("no_such_dir/out.png").to_str().unwrap(),
        "--fill-rect",
        "26,18,12,12",
    ]);
    assert_ne!(missing_parent.status.code(), Some(0));

    // Dangling symlink must be rejected when --overwrite is absent
    let dangling_link = dir.join("dangling_out.png");
    std::os::unix::fs::symlink(dir.join("does_not_exist_target.png"), &dangling_link).unwrap();
    let dangling_res = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_png.to_str().unwrap(),
        "--output",
        dangling_link.to_str().unwrap(),
        "--fill-rect",
        "26,18,12,12",
    ]);
    assert_ne!(dangling_res.status.code(), Some(0));
    assert!(fs::symlink_metadata(&dangling_link).is_ok());

    // Symlink pointing to a directory must be rejected even with --overwrite
    let dir_link = dir.join("dir_link");
    std::os::unix::fs::symlink(&sub_dir, &dir_link).unwrap();
    let dir_link_res = run_shitateya(&[
        "cli",
        "content-aware-fill",
        "--input",
        in_png.to_str().unwrap(),
        "--output",
        dir_link.to_str().unwrap(),
        "--overwrite",
        "--fill-rect",
        "26,18,12,12",
    ]);
    assert_ne!(dir_link_res.status.code(), Some(0));
    assert!(fs::symlink_metadata(&dir_link)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(count_tmp_residuals(&dir.path), 0);
}
