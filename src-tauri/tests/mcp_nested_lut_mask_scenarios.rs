//! 利用者シナリオ: 外部アシスタント（MCP）および端末（CLI）から
//! 複合クリップ（#477）・Photo レイヤーマスク切替（#627）・カスタム `.cube` 3D/1D LUT・
//! Fairlight Voice Cleanup（声の整音）を人間と同じ `.sht` 作品ファイルへ設定・確認・変更・解除し、
//! プレビュー↔書き出し一致、冪等性、ロック保護、非破壊日本語検証まで実証する（Issue #647）。

use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::timeline::domain::AudioMixPreset;
use shitateya_core::media_binaries::{media_command, MediaBinary};
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_studio_parity_647_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn path_str(&self, name: &str) -> String {
        self.path(name).to_string_lossy().into_owned()
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct McpClient<'a> {
    session: McpSession<'a>,
    next_id: AtomicU32,
}

impl<'a> McpClient<'a> {
    fn new(app: &'a ShitateyaApp) -> Self {
        Self {
            session: McpSession::new(app),
            next_id: AtomicU32::new(1),
        }
    }

    fn raw(&self, method: &str, params: Value) -> Value {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        self.session
            .handle_line(&req.to_string())
            .expect("MCP responds")
    }

    fn call_ok(&self, name: &str, args: Value) -> Value {
        let resp = self.raw("tools/call", json!({ "name": name, "arguments": args }));
        assert_eq!(
            resp["result"]["isError"], false,
            "MCP tool '{name}' failed unexpectedly: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    }

    fn call_err(&self, name: &str, args: Value) -> String {
        let resp = self.raw("tools/call", json!({ "name": name, "arguments": args }));
        assert_eq!(
            resp["result"]["isError"], true,
            "MCP tool '{name}' must fail on invalid arguments {args}, got: {resp}"
        );
        resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }
}

fn run_cli(args: &[&str]) -> (i32, Value, String) {
    let bin = env!("CARGO_BIN_EXE_shitateya");
    let output = Command::new(bin)
        .args(args)
        .output()
        .expect("run shitateya cli binary");
    let code = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let parsed =
        serde_json::from_str::<Value>(&stdout).unwrap_or_else(|_| json!({ "raw": stdout }));
    (code, parsed, stderr)
}

fn contains_japanese(text: &str) -> bool {
    text.chars().any(|ch| {
        ('\u{3040}'..='\u{30ff}').contains(&ch) || ('\u{4e00}'..='\u{9fff}').contains(&ch)
    })
}

fn assert_japanese_error_no_english_leak(err: &str, context: &str) {
    assert!(
        contains_japanese(err),
        "{context}: エラーが日本語であること: {err}"
    );
    for forbidden in [
        "SyncFailure",
        "Sync channel failure",
        "Invalid timeline specification",
        "parameter '",
        "Custom LUT",
        "Voice cleanup",
        "is locked",
        "TrackNotFound",
        "ClipNotFound",
        "(1-level nesting only)",
        "Compound clip",
        "Nested clip",
        "Proxy clip",
        "not a compound clip",
        "is not a subtitle track",
        "already exists",
        "must not be empty",
        "voice_cleanup.",
        "must be finite",
        "must be within",
        "Layer '",
        "Track not found",
        "Clip not found",
        "Unsupported tool",
    ] {
        assert!(
            !err.contains(forbidden),
            "{context}: 英語原文 '{forbidden}' が漏れないこと: {err}"
        );
    }
}

fn write_solid_png(path: &Path, width: u32, height: u32, rgba: [u8; 4]) {
    let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
    img.save_with_format(path, ImageFormat::Png)
        .expect("write solid png");
}

fn write_multitone_wav(path: &Path, sample_rate: u32, duration_sec: f64, freqs: &[(f64, f64)]) {
    let total_samples = (sample_rate as f64 * duration_sec).round() as usize;
    let data_bytes = (total_samples * 2) as u32;
    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    buf.extend_from_slice(b"WAVEfmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
    buf.extend_from_slice(&1u16.to_le_bytes()); // mono
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    buf.extend_from_slice(&2u16.to_le_bytes());
    buf.extend_from_slice(&16u16.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..total_samples {
        let t = i as f64 / sample_rate as f64;
        let sample: f64 = freqs
            .iter()
            .map(|(hz, amp)| amp * (2.0 * PI * hz * t).sin())
            .sum();
        let clamped = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        buf.extend_from_slice(&clamped.to_le_bytes());
    }
    fs::write(path, buf).expect("write multitone wav");
}

fn read_wav_mono_f64(path: &Path) -> (u32, Vec<f64>) {
    let bytes = fs::read(path).expect("read wav");
    assert!(bytes.len() > 44, "wav too short");
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]) as usize;
    let sample_rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
    let bits = u16::from_le_bytes([bytes[34], bytes[35]]);
    assert_eq!(bits, 16, "expected 16-bit PCM WAV");
    let data = &bytes[44..];
    let frame_bytes = channels * 2;
    let frames = data.len() / frame_bytes;
    let mut mono = Vec::with_capacity(frames);
    for f in 0..frames {
        let mut sum = 0.0;
        for ch in 0..channels {
            let off = f * frame_bytes + ch * 2;
            let s = i16::from_le_bytes([data[off], data[off + 1]]) as f64 / 32768.0;
            sum += s;
        }
        mono.push(sum / channels as f64);
    }
    (sample_rate, mono)
}

/// Computes single-frequency DFT magnitude (steady-state region) in dBFS-like linear scale.
fn dft_magnitude(samples: &[f64], sample_rate: u32, freq_hz: f64) -> f64 {
    let start = samples.len() / 5; // skip initial filter transient
    let seg = &samples[start..];
    let n = seg.len();
    assert!(n > 0, "empty segment");
    let mut re = 0.0;
    let mut im = 0.0;
    for (i, &x) in seg.iter().enumerate() {
        let win = 0.5 * (1.0 - (2.0 * PI * i as f64 / n as f64).cos()); // Hann window
        let angle = 2.0 * PI * freq_hz * (i as f64 / sample_rate as f64);
        re += x * win * angle.cos();
        im -= x * win * angle.sin();
    }
    (re * re + im * im).sqrt() / n as f64
}

fn rms_slice(samples: &[f64], start_idx: usize, end_idx: usize) -> f64 {
    let s = start_idx.min(samples.len());
    let e = end_idx.min(samples.len());
    if e <= s {
        return 0.0;
    }
    let sum_sq: f64 = samples[s..e].iter().map(|v| v * v).sum();
    (sum_sq / (e - s) as f64).sqrt()
}

fn mean_rgb_region(img: &RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32) -> [f64; 3] {
    let mut r = 0.0;
    let mut g = 0.0;
    let mut b = 0.0;
    let mut count = 0.0;
    for y in y0..y1.min(img.height()) {
        for x in x0..x1.min(img.width()) {
            let p = img.get_pixel(x, y);
            r += f64::from(p[0]);
            g += f64::from(p[1]);
            b += f64::from(p[2]);
            count += 1.0;
        }
    }
    [r / count, g / count, b / count]
}

fn mean_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let total_px = (a.width() * a.height()) as f64;
    let sum: f64 = a
        .pixels()
        .zip(b.pixels())
        .map(|(pa, pb)| {
            (f64::from(pa[0]) - f64::from(pb[0])).abs()
                + (f64::from(pa[1]) - f64::from(pb[1])).abs()
                + (f64::from(pa[2]) - f64::from(pb[2])).abs()
        })
        .sum();
    sum / (total_px * 3.0)
}

fn psnr_rgb(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions(), "dimensions must match");
    let total_px = (a.width() * a.height()) as f64;
    let mse: f64 = a
        .pixels()
        .zip(b.pixels())
        .map(|(pa, pb)| {
            let dr = f64::from(pa[0]) - f64::from(pb[0]);
            let dg = f64::from(pa[1]) - f64::from(pb[1]);
            let db = f64::from(pa[2]) - f64::from(pb[2]);
            dr * dr + dg * dg + db * db
        })
        .sum::<f64>()
        / (total_px * 3.0);
    if mse <= 1e-12 {
        f64::INFINITY
    } else {
        10.0 * ((255.0_f64 * 255.0_f64) / mse).log10()
    }
}

fn render_png(mcp: &McpClient<'_>, project_path: &str, out: &Path, time_ms: u32) -> RgbaImage {
    mcp.call_ok(
        "render_timeline_frame",
        json!({
            "project_path": project_path,
            "time_ms": time_ms,
            "output_path": out.to_string_lossy(),
        }),
    );
    image::open(out).expect("open rendered png").to_rgba8()
}

fn export_mp4(mcp: &McpClient<'_>, project_path: &str, out: &Path) {
    mcp.call_ok(
        "export_video",
        json!({
            "project_path": project_path,
            "output_path": out.to_string_lossy(),
            "quality": "draft",
        }),
    );
    let meta = fs::metadata(out).expect("mp4 exists");
    assert!(meta.len() > 1000, "exported mp4 must be non-empty");
}

fn extract_mp4_frame_at_sec(mp4: &Path, sec: f64) -> RgbaImage {
    let out_png = mp4.with_extension(format!("frame_{:.3}.png", sec));
    let status = media_command(MediaBinary::Ffmpeg)
        .expect("resolve ffmpeg")
        .args([
            "-y",
            "-ss",
            &format!("{sec:.3}"),
            "-i",
            mp4.to_str().unwrap(),
            "-frames:v",
            "1",
            out_png.to_str().unwrap(),
        ])
        .output()
        .expect("ffmpeg extract frame");
    assert!(
        status.status.success(),
        "ffmpeg extract frame failed: {}",
        String::from_utf8_lossy(&status.stderr)
    );
    let img = image::open(&out_png)
        .expect("open extracted frame")
        .to_rgba8();
    let _ = fs::remove_file(&out_png);
    img
}

fn export_wav_via_app(project_path: &str, out: &Path) -> (u32, Vec<f64>) {
    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .open_project_from_path(project_path, "test")
        .expect("open .sht for wav export");
    app.export_audio_wav(&snap.document.id, out, AudioMixPreset::FullMix)
        .expect("export audio wav");
    read_wav_mono_f64(out)
}

fn swap_rb_cube_3d(title: &str) -> String {
    // LUT_3D_SIZE 2: R varies fastest, then G, then B.
    // Maps input (r, g, b) -> output (b, g, r), strongly shifting red <-> blue.
    format!(
        "TITLE \"{title}\"\n\
         LUT_3D_SIZE 2\n\
         0.0 0.0 0.0\n\
         0.0 0.0 1.0\n\
         0.0 1.0 0.0\n\
         0.0 1.0 1.0\n\
         1.0 0.0 0.0\n\
         1.0 0.0 1.0\n\
         1.0 1.0 0.0\n\
         1.0 1.0 1.0\n"
    )
}

fn warm_bright_cube_1d(title: &str) -> String {
    // 1D LUT inverting red downward and boosting green/blue strongly so the shift is unmistakable.
    format!(
        "TITLE \"{title}\"\n\
         LUT_1D_SIZE 2\n\
         0.90 0.10 0.80\n\
         0.10 0.95 1.00\n"
    )
}

fn add_solid_layer(mcp: &McpClient<'_>, project_path: &str, name: &str, fill_hex: &str) -> String {
    let resp = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": name,
            "kind": "solid_fill",
            "fill_hex": fill_hex,
        }),
    );
    resp["project"]["layers"]
        .as_array()
        .expect("layers array")
        .last()
        .expect("new layer")
        .get("id")
        .and_then(Value::as_str)
        .expect("layer id")
        .to_string()
}

fn create_basic_project(dir: &ScratchDir, mcp: &McpClient<'_>, name: &str) -> String {
    let path = dir.path_str(&format!("{name}.sht"));
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": path,
            "name": name,
            "width": 160,
            "height": 120,
            "fps": 30,
            "background_hex": "#101418",
        }),
    );
    path
}

#[test]
fn scenario_tools_list_exposes_138_tools_including_studio_parity() {
    let app = ShitateyaApp::with_in_memory_presets();
    let full_session = McpSession::with_exposure(
        &app,
        shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
    );
    let listed = full_session
        .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
        .expect("full tools/list responds");
    let tools = listed["result"]["tools"].as_array().expect("tools array");
    assert_eq!(
        tools.len(),
        149,
        "expected exact 149 MCP tools (146 catalog + 3 meta) in full mode"
    );
    let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    for expected in [
        "create_compound_clip",
        "place_compound_clip_reference",
        "update_compound_nested_clip",
        "manage_compound_clip",
        "set_layer_mask_options",
        "upsert_custom_lut",
        "delete_custom_lut",
        "set_track_voice_cleanup",
    ] {
        assert!(
            names.contains(&expected),
            "tools/list must include '{expected}'"
        );
    }
}

#[test]
fn scenario_1_compound_clips_full_lifecycle_propagation_unlink_decompose_and_audio() {
    let dir = ScratchDir::new("compound_lifecycle");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path = create_basic_project(&dir, &mcp, "compound_demo");

    let red_png = dir.path("red.png");
    let blue_png = dir.path("blue.png");
    let tone_wav = dir.path("tone.wav");
    write_solid_png(&red_png, 160, 120, [220, 40, 40, 255]);
    write_solid_png(&blue_png, 160, 120, [40, 80, 230, 255]);
    write_multitone_wav(&tone_wav, 48_000, 1.0, &[(440.0, 0.5)]);

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "v_clip_1",
            "name": "赤シーン",
            "source_path": red_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 1000,
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "id": "a_clip_1",
            "name": "声トーン",
            "source_path": tone_wav.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 1000,
        }),
    );

    let baseline_png = render_png(&mcp, &project_path, &dir.path("base.png"), 500);
    let (base_sr, base_wav) = export_wav_via_app(&project_path, &dir.path("base.wav"));
    assert!(
        rms_slice(
            &base_wav,
            (base_sr as usize) / 4,
            (base_sr as usize) * 3 / 4
        ) > 0.1,
        "baseline audio must be audible"
    );

    // Create compound clip combining video + audio
    let created = mcp.call_ok(
        "create_compound_clip",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "name": "共通オープニング",
            "selections": [
                { "track_id": "v1", "clip_id": "v_clip_1" },
                { "track_id": "a_bgm", "clip_id": "a_clip_1" }
            ],
        }),
    );
    assert_eq!(created["compound_definition"]["id"], "scene_shared");

    // Place a second linked reference at 2000ms with usage_label & episode_label
    let placed = mcp.call_ok(
        "place_compound_clip_reference",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "target_track_id": "v1",
            "clip_id": "ref_second",
            "start_ms": 2000,
            "usage_label": "回想",
            "episode_label": "第2話",
        }),
    );
    assert_eq!(placed["proxy_clip"]["id"], "ref_second");

    // inspect_usages must be read-only and leave .sht bytes + undo/redo flags unchanged
    let bytes_before_inspect = fs::read(&project_path).unwrap();
    let inspected_before = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    let usages = mcp.call_ok(
        "manage_compound_clip",
        json!({
            "project_path": project_path,
            "action": "inspect_usages",
            "compound_id": "scene_shared",
        }),
    );
    assert_eq!(usages["impact"]["is_shared"], true);
    assert_eq!(usages["impact"]["usage_count"], 2);
    assert_eq!(usages["impact"]["affected_episodes"], json!(["第2話"]));
    let usage_list = usages["impact"]["usages"].as_array().unwrap();
    assert!(
        usage_list
            .iter()
            .any(|u| u["clip_id"] == "ref_second" && u["usage_label"] == "回想"),
        "inspect_usages must return usage_label"
    );
    assert_eq!(
        fs::read(&project_path).unwrap(),
        bytes_before_inspect,
        "inspect_usages must not rewrite .sht"
    );
    let inspected_after = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(inspected_after["can_undo"], inspected_before["can_undo"]);
    assert_eq!(inspected_after["can_redo"], inspected_before["can_redo"]);

    // Edit nested video clip via CLI apply (swap source_path -> blue.png, keep other fields)
    let cli_payload = json!({
        "project_path": project_path,
        "compound_id": "scene_shared",
        "track_id": "v1",
        "clip_id": "v_clip_1",
        "source_path": blue_png.to_string_lossy(),
    })
    .to_string();
    let (code, _out, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "update_compound_nested_clip",
        &cli_payload,
    ]);
    assert_eq!(code, 0, "CLI update_compound_nested_clip failed: {stderr}");

    // Also mute nested audio clip via MCP and verify omitted fields remain intact
    mcp.call_ok(
        "update_compound_nested_clip",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "track_id": "a_bgm",
            "clip_id": "a_clip_1",
            "muted": true,
        }),
    );

    // Check Preview PNG & Export MP4 at BOTH references (500ms and 2500ms)
    let ref1_png = render_png(&mcp, &project_path, &dir.path("ref1_blue.png"), 500);
    let ref2_png = render_png(&mcp, &project_path, &dir.path("ref2_blue.png"), 2500);
    assert!(
        mean_rgb_diff(&baseline_png, &ref1_png) > 50.0,
        "ref1 must reflect blue update"
    );
    assert!(
        mean_rgb_diff(&ref1_png, &ref2_png) < 1.0,
        "both linked references must look identical"
    );

    let mp4_path = dir.path("compound_both_blue.mp4");
    export_mp4(&mcp, &project_path, &mp4_path);
    let ref1_mp4 = extract_mp4_frame_at_sec(&mp4_path, 0.5);
    let ref2_mp4 = extract_mp4_frame_at_sec(&mp4_path, 2.5);
    assert!(
        psnr_rgb(&ref1_png, &ref1_mp4) >= 26.0,
        "ref1 PNG vs MP4 parity failed: {}",
        psnr_rgb(&ref1_png, &ref1_mp4)
    );
    assert!(
        psnr_rgb(&ref2_png, &ref2_mp4) >= 26.0,
        "ref2 PNG vs MP4 parity failed: {}",
        psnr_rgb(&ref2_png, &ref2_mp4)
    );

    // Audio propagation check in exported WAV across both references
    let (muted_sr, muted_wav) = export_wav_via_app(&project_path, &dir.path("muted.wav"));
    let ref1_rms = rms_slice(
        &muted_wav,
        (muted_sr as usize) / 4,
        (muted_sr as usize) * 3 / 4,
    );
    let ref2_rms = rms_slice(
        &muted_wav,
        (muted_sr as usize) * 2 + (muted_sr as usize) / 4,
        (muted_sr as usize) * 2 + (muted_sr as usize) * 3 / 4,
    );
    assert!(ref1_rms < 1e-4, "ref1 audio must be muted: {ref1_rms}");
    assert!(ref2_rms < 1e-4, "ref2 audio must be muted: {ref2_rms}");

    // Partial update preserves omitted fields & untrimmed proxy duration sync
    let dur_updated = mcp.call_ok(
        "update_compound_nested_clip",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "track_id": "v1",
            "clip_id": "v_clip_1",
            "duration_ms": 1200,
        }),
    );
    let def_tracks = dur_updated["timeline"]["compound_definitions"]["scene_shared"]["tracks"]
        .as_array()
        .unwrap();
    let nested_v = def_tracks
        .iter()
        .flat_map(|t| t["clips"].as_array().unwrap())
        .find(|c| c["id"] == "v_clip_1")
        .expect("nested v_clip_1");
    assert_eq!(nested_v["name"], "赤シーン", "omitted name must persist");
    assert!(
        nested_v["source_path"]
            .as_str()
            .is_some_and(|p| p.ends_with("/blue.png")),
        "omitted source_path must persist: {}",
        nested_v["source_path"]
    );
    assert_eq!(nested_v["duration_ms"], 1200);
    let proxy_ref2 = dur_updated["timeline"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|t| t["clips"].as_array().unwrap())
        .find(|c| c["id"] == "ref_second")
        .expect("ref_second proxy");
    assert_eq!(
        proxy_ref2["duration_ms"], 1200,
        "untrimmed proxy duration must sync with nested clip duration"
    );

    // Partial update of transform, adjustment, fit_mode, and scene_settings + idempotent no-op
    let styled = mcp.call_ok(
        "update_compound_nested_clip",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "track_id": "v1",
            "clip_id": "v_clip_1",
            "transform": { "zoom": 1.25 },
            "adjustment": { "exposure": 0.3 },
            "fit_mode": "cover",
            "scene_settings": {
                "character_ids": ["hero"],
                "location_id": "station"
            },
        }),
    );
    assert_eq!(styled["changed"], true);
    let styled_v = styled["timeline"]["compound_definitions"]["scene_shared"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|t| t["clips"].as_array().unwrap())
        .find(|c| c["id"] == "v_clip_1")
        .unwrap();
    assert_eq!(styled_v["transform"]["zoom"], 1.25);
    assert_eq!(styled_v["transform"]["opacity"], 1.0); // omitted transform field kept
    assert_eq!(styled_v["adjustment"]["exposure"], 0.3);
    assert_eq!(styled_v["fit_mode"], "cover");
    assert_eq!(
        styled["timeline"]["compound_definitions"]["scene_shared"]["clip_scene_settings"]
            ["v_clip_1"]["location_id"],
        "station"
    );
    // Idempotency with non-empty Redo stack
    mcp.call_ok(
        "update_compound_nested_clip",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "track_id": "v1",
            "clip_id": "v_clip_1",
            "fit_mode": "contain",
        }),
    );
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let pre_idem_nested = fs::read(&project_path).unwrap();
    let nested_idem = mcp.call_ok(
        "update_compound_nested_clip",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "track_id": "v1",
            "clip_id": "v_clip_1",
            "fit_mode": "cover",
            "transform": { "zoom": 1.25 },
        }),
    );
    assert_eq!(nested_idem["changed"], false);
    assert_eq!(nested_idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), pre_idem_nested);

    // Unlink second reference instance -> gets a NEW compound_id != scene_shared
    let unlinked = mcp.call_ok(
        "manage_compound_clip",
        json!({
            "project_path": project_path,
            "action": "unlink",
            "track_id": "v1",
            "clip_id": "ref_second",
            "new_name": "独立回想",
        }),
    );
    let new_compound_id = unlinked["definition"]["id"]
        .as_str()
        .expect("new compound id")
        .to_string();
    assert_ne!(new_compound_id, "scene_shared", "unlink must mint new id");

    let shared_after_unlink = mcp.call_ok(
        "manage_compound_clip",
        json!({
            "project_path": project_path,
            "action": "inspect_usages",
            "compound_id": "scene_shared",
        }),
    );
    assert_eq!(shared_after_unlink["impact"]["is_shared"], false);
    assert_eq!(shared_after_unlink["impact"]["usage_count"], 1);

    let detached_usages = mcp.call_ok(
        "manage_compound_clip",
        json!({
            "project_path": project_path,
            "action": "inspect_usages",
            "compound_id": new_compound_id,
        }),
    );
    assert_eq!(detached_usages["impact"]["is_shared"], false);
    assert_eq!(detached_usages["impact"]["usage_count"], 1);

    // Unlink when usage_count == 1 renames in place without duplicating definition
    let renamed = mcp.call_ok(
        "manage_compound_clip",
        json!({
            "project_path": project_path,
            "action": "unlink",
            "track_id": "v1",
            "clip_id": "ref_second",
            "new_name": "独立回想改",
        }),
    );
    assert_eq!(renamed["definition"]["id"], new_compound_id);
    assert_eq!(renamed["definition"]["name"], "独立回想改");

    // Edit original scene_shared back to red -> ref1 turns red, ref2 stays blue!
    mcp.call_ok(
        "update_compound_nested_clip",
        json!({
            "project_path": project_path,
            "compound_id": "scene_shared",
            "track_id": "v1",
            "clip_id": "v_clip_1",
            "source_path": red_png.to_string_lossy(),
        }),
    );
    let ref1_red = render_png(&mcp, &project_path, &dir.path("ref1_red.png"), 500);
    let ref2_still_blue = render_png(&mcp, &project_path, &dir.path("ref2_still_blue.png"), 2500);
    let r1_rgb = mean_rgb_region(&ref1_red, 40, 30, 120, 90);
    let r2_rgb = mean_rgb_region(&ref2_still_blue, 40, 30, 120, 90);
    assert!(r1_rgb[0] > r1_rgb[2] + 80.0, "ref1 must be red: {r1_rgb:?}");
    assert!(
        r2_rgb[2] > r2_rgb[0] + 80.0,
        "unlinked ref2 must stay blue: {r2_rgb:?}"
    );

    // Decompose ref_second back into flat clips
    let decomposed = mcp.call_ok(
        "manage_compound_clip",
        json!({
            "project_path": project_path,
            "action": "decompose",
            "track_id": "v1",
            "clip_id": "ref_second",
        }),
    );
    let restored = decomposed["restored_selections"].as_array().unwrap();
    assert_eq!(restored.len(), 2, "must restore both video and audio clips");

    // Undo / Redo decompose and verify fresh .sht reload persistence
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let fresh_snap = fresh_app
        .open_project_from_path(&project_path, "reload")
        .expect("reload .sht");
    let fresh_tl = fresh_app.get_timeline(&fresh_snap.document.id).unwrap();
    assert!(fresh_tl.compound_definitions.contains_key("scene_shared"));
    assert!(fresh_tl.compound_definitions.contains_key(&new_compound_id));

    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    let fresh_app2 = ShitateyaApp::with_in_memory_presets();
    let fresh_snap2 = fresh_app2
        .open_project_from_path(&project_path, "reload2")
        .expect("reload .sht after redo");
    let fresh_tl2 = fresh_app2.get_timeline(&fresh_snap2.document.id).unwrap();
    assert!(
        fresh_tl2.find_clip("ref_second").is_none(),
        "decomposed proxy must remain removed after redo + reload"
    );
}

#[test]
fn scenario_2_photo_layer_mask_options_regions_parity_lock_and_idempotency() {
    let dir = ScratchDir::new("photo_mask");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path = create_basic_project(&dir, &mcp, "mask_demo");

    // Blue background layer
    let bg_blue_id = add_solid_layer(&mcp, &project_path, "背景青", "#0044ff");
    // Red foreground layer
    let fg_red_id = add_solid_layer(&mcp, &project_path, "前景赤", "#ff2222");
    // Mask-less layer check (setting flags succeeds, persists, does not affect pixels)
    mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": bg_blue_id,
            "mask_disabled": true,
            "mask_inverted": false,
        }),
    );

    // Paint a mask stroke hiding the LEFT half (x in 0..80) of fg_red
    mcp.call_ok(
        "append_layer_brush_stroke",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "id": "mask_left",
            "mode": "mask_hide",
            "color_hex": "#000000",
            "radius_px": 70.0,
            "hardness": 1.0,
            "opacity": 1.0,
            "points": [[0.0, 60.0], [10.0, 60.0]],
        }),
    );

    let export_both = |label: &str| -> (RgbaImage, RgbaImage, RgbaImage) {
        let png_path = dir.path(&format!("{label}.png"));
        let jpg_path = dir.path(&format!("{label}.jpg"));
        mcp.call_ok(
            "export_image",
            json!({ "project_path": project_path, "output_path": png_path.to_string_lossy(), "format": "png" }),
        );
        mcp.call_ok(
            "export_image",
            json!({ "project_path": project_path, "output_path": jpg_path.to_string_lossy(), "format": "jpeg" }),
        );
        let reload = ShitateyaApp::with_in_memory_presets();
        let snap = reload
            .open_project_from_path(&project_path, "preview_check")
            .unwrap();
        let preview = reload.render_project_preview(&snap.document.id).unwrap();
        let preview_img = image::load_from_memory(&preview.bytes)
            .expect("decode preview")
            .to_rgba8();
        (
            preview_img,
            image::open(&png_path).unwrap().to_rgba8(),
            image::open(&jpg_path).unwrap().to_rgba8(),
        )
    };

    // Baseline: left half blue (masked out), right half red (visible)
    let (prev_base, png_base, _jpg_base) = export_both("mask_base");
    let left_base = mean_rgb_region(&png_base, 10, 40, 50, 80);
    let right_base = mean_rgb_region(&png_base, 110, 40, 150, 80);
    assert!(
        left_base[2] > left_base[0] + 100.0,
        "baseline left must be blue: {left_base:?}"
    );
    assert!(
        right_base[0] > right_base[2] + 100.0,
        "baseline right must be red: {right_base:?}"
    );
    assert!(psnr_rgb(&prev_base, &png_base) >= 40.0);

    // 1. Disable mask (mask_inverted omitted -> stays false): BOTH halves red across all 3 paths
    let disabled = mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "mask_disabled": true,
        }),
    );
    assert_eq!(disabled["changed"], true);
    assert_eq!(disabled["mask_disabled"], true);
    assert_eq!(disabled["mask_inverted"], false);

    let (prev_dis, png_dis, jpg_dis) = export_both("mask_disabled");
    for (name, img) in [
        ("preview", &prev_dis),
        ("png", &png_dis),
        ("jpeg", &jpg_dis),
    ] {
        let l = mean_rgb_region(img, 10, 40, 50, 80);
        let r = mean_rgb_region(img, 110, 40, 150, 80);
        assert!(
            l[0] > l[2] + 100.0,
            "{name} disabled left must be red: {l:?}"
        );
        assert!(
            r[0] > r[2] + 100.0,
            "{name} disabled right must be red: {r:?}"
        );
    }

    // Partial update: omit mask_disabled while changing mask_inverted -> mask_disabled MUST stay true!
    let keep_dis = mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "mask_inverted": true,
        }),
    );
    assert_eq!(
        keep_dis["mask_disabled"], true,
        "omitted mask_disabled must remain true"
    );
    assert_eq!(keep_dis["mask_inverted"], true);

    // 2. Invert mask (CLI apply): mask_disabled=false, mask_inverted=true -> left red, right blue!
    let payload = json!({
        "project_path": project_path,
        "layer_id": fg_red_id,
        "mask_disabled": false,
        "mask_inverted": true,
    })
    .to_string();
    let (code, _out, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_layer_mask_options",
        &payload,
    ]);
    assert_eq!(code, 0, "CLI set_layer_mask_options failed: {stderr}");

    let (prev_inv, png_inv, jpg_inv) = export_both("mask_inverted");
    for (name, img) in [
        ("preview", &prev_inv),
        ("png", &png_inv),
        ("jpeg", &jpg_inv),
    ] {
        let l = mean_rgb_region(img, 10, 40, 50, 80);
        let r = mean_rgb_region(img, 110, 40, 150, 80);
        assert!(
            l[0] > l[2] + 100.0,
            "{name} inverted left must be red: {l:?}"
        );
        assert!(
            r[2] > r[0] + 100.0,
            "{name} inverted right must be blue: {r:?}"
        );
    }

    // 3. Idempotency check with NON-EMPTY Redo stack!
    // Perform in-session MCP edits (since CLI ran in a separate process) so Undo/Redo stack lives in this session.
    mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "mask_disabled": true,
            "mask_inverted": true,
        }),
    );
    mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "mask_disabled": false,
            "mask_inverted": true,
        }),
    );
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let pre_idem_bytes = fs::read(&project_path).unwrap();
    let pre_idem_state = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(
        pre_idem_state["can_redo"], true,
        "redo stack must be non-empty"
    );

    let idem = mcp.call_ok(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "mask_disabled": true,
            "mask_inverted": true,
        }),
    );
    assert_eq!(idem["changed"], false);
    assert_eq!(
        idem["can_redo"], true,
        "idempotent no-op must preserve redo stack"
    );
    assert_eq!(
        fs::read(&project_path).unwrap(),
        pre_idem_bytes,
        "idempotent no-op must not rewrite .sht"
    );

    // 4. Locked layer rejection happens BEFORE idempotent short-circuit (both same & different values)
    mcp.call_ok(
        "set_layer_locked",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "locked": true,
        }),
    );
    let locked_bytes = fs::read(&project_path).unwrap();
    let err_diff = mcp.call_err(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "mask_disabled": false,
        }),
    );
    assert_japanese_error_no_english_leak(&err_diff, "locked layer diff");
    let err_same = mcp.call_err(
        "set_layer_mask_options",
        json!({
            "project_path": project_path,
            "layer_id": fg_red_id,
            "mask_disabled": true,
            "mask_inverted": true,
        }),
    );
    assert_japanese_error_no_english_leak(&err_same, "locked layer same values");
    assert_eq!(
        fs::read(&project_path).unwrap(),
        locked_bytes,
        "locked layer rejection must not rewrite .sht"
    );

    // Reload persistence check
    let fresh = ShitateyaApp::with_in_memory_presets();
    let snap = fresh
        .open_project_from_path(&project_path, "reload")
        .unwrap();
    let fg = snap
        .document
        .layers
        .iter()
        .find(|l| l.id == fg_red_id)
        .unwrap();
    assert!(fg.mask_disabled);
    assert!(fg.mask_inverted);
}

#[test]
fn scenario_3_custom_cube_luts_3d_1d_intensity_bypass_multiple_refs_and_guards() {
    let dir = ScratchDir::new("custom_lut");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path = create_basic_project(&dir, &mcp, "lut_demo");

    let red_png = dir.path("red.png");
    write_solid_png(&red_png, 160, 120, [220, 30, 30, 255]);

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_a",
            "name": "赤A",
            "source_path": red_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 1000,
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_b",
            "name": "赤B",
            "source_path": red_png.to_string_lossy(),
            "start_ms": 1000,
            "duration_ms": 1000,
        }),
    );

    let base_png = render_png(&mcp, &project_path, &dir.path("base.png"), 500);
    let base_rgb = mean_rgb_region(&base_png, 40, 30, 120, 90);
    assert!(
        base_rgb[0] > base_rgb[2] + 100.0,
        "base must be red: {base_rgb:?}"
    );

    // TITLE precedence 3-tier check:
    // (a) .cube TITLE wins over explicit title arg
    let cube_titled = swap_rb_cube_3d("内部タイトル優先");
    let t1 = mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "title_tier_a",
            "title": "外部指定タイトル",
            "cube_text": cube_titled,
        }),
    );
    assert_eq!(t1["lut"]["title"], "内部タイトル優先");
    // (b) no TITLE in .cube -> explicit title arg wins
    let cube_no_title = "LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n";
    let t2 = mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "title_tier_b",
            "title": "フォールバック名",
            "cube_text": cube_no_title,
        }),
    );
    assert_eq!(t2["lut"]["title"], "フォールバック名");
    // (c) no TITLE in .cube and title omitted -> falls back to lut_id
    let t3 = mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "title_tier_c",
            "cube_text": cube_no_title,
        }),
    );
    assert_eq!(t3["lut"]["title"], "title_tier_c");

    // Upsert 3D LUT (red<->blue swap) and apply to clip_a simultaneously (2 undo steps)
    let swap_cube = swap_rb_cube_3d("赤青入替");
    let up = mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "my_swap_lut",
            "cube_text": swap_cube,
            "apply_to_clip_id": "clip_a",
            "intensity": 1.0,
        }),
    );
    assert_eq!(up["changed"], true);
    assert_eq!(up["lut"]["title"], "赤青入替");
    // Verify 2 undo steps undo clip binding then LUT registration!
    let u1 = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert!(u1["timeline"]["custom_luts"].get("my_swap_lut").is_some());
    assert!(u1["timeline"]["clip_advanced_color"]
        .get("clip_a")
        .is_none());
    let u2 = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert!(u2["timeline"]["custom_luts"].get("my_swap_lut").is_none());
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));

    // Apply same LUT to clip_b (only clip binding changes -> 1 undo step)
    mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "my_swap_lut",
            "cube_text": swap_cube,
            "apply_to_clip_id": "clip_b",
            "intensity": 1.0,
        }),
    );
    let ub1 = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert!(ub1["timeline"]["custom_luts"].get("my_swap_lut").is_some());
    assert!(ub1["timeline"]["clip_advanced_color"]
        .get("clip_b")
        .is_none());
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));

    // Preview PNG + Export MP4 parity at full intensity
    let lut_png = render_png(&mcp, &project_path, &dir.path("lut_full.png"), 500);
    let lut_rgb = mean_rgb_region(&lut_png, 40, 30, 120, 90);
    assert!(
        lut_rgb[2] > lut_rgb[0] + 100.0,
        "3D LUT must shift red -> blue: {lut_rgb:?}"
    );
    let mp4_path = dir.path("lut_out.mp4");
    export_mp4(&mcp, &project_path, &mp4_path);
    let lut_mp4 = extract_mp4_frame_at_sec(&mp4_path, 0.5);
    assert!(
        psnr_rgb(&lut_png, &lut_mp4) >= 26.0,
        "LUT PNG vs MP4 parity failed: {}",
        psnr_rgb(&lut_png, &lut_mp4)
    );

    // Intensity 0.5 -> midpoint between red & blue
    mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "my_swap_lut",
            "cube_text": swap_cube,
            "apply_to_clip_id": "clip_a",
            "intensity": 0.5,
        }),
    );
    let half_png = render_png(&mcp, &project_path, &dir.path("lut_half.png"), 500);
    let half_rgb = mean_rgb_region(&half_png, 40, 30, 120, 90);
    assert!(
        (half_rgb[0] - half_rgb[2]).abs() < 40.0,
        "intensity=0.5 must blend red & blue: {half_rgb:?}"
    );

    // Bypassed=true -> matches baseline
    mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "my_swap_lut",
            "cube_text": swap_cube,
            "apply_to_clip_id": "clip_a",
            "bypassed": true,
        }),
    );
    let bypass_png = render_png(&mcp, &project_path, &dir.path("lut_bypass.png"), 500);
    assert!(
        mean_rgb_diff(&base_png, &bypass_png) < 1.0,
        "bypassed LUT must match baseline"
    );

    // Idempotency with non-empty Redo stack
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let pre_idem_bytes = fs::read(&project_path).unwrap();
    let idem = mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "my_swap_lut",
            "cube_text": swap_cube,
            "apply_to_clip_id": "clip_a",
            "intensity": 0.5,
        }),
    );
    assert_eq!(idem["changed"], false);
    assert_eq!(idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), pre_idem_bytes);

    // 1D LUT check via CLI apply
    let cube_1d = warm_bright_cube_1d("温かみ1D");
    let cli_1d = json!({
        "project_path": project_path,
        "lut_id": "my_1d_lut",
        "cube_text": cube_1d,
        "apply_to_clip_id": "clip_a",
        "intensity": 1.0,
        "bypassed": false,
    })
    .to_string();
    let (code, _out, stderr) =
        run_cli(&["cli", "apply", &project_path, "upsert_custom_lut", &cli_1d]);
    assert_eq!(code, 0, "CLI upsert_custom_lut 1D failed: {stderr}");
    let png_1d = render_png(&mcp, &project_path, &dir.path("lut_1d.png"), 500);
    assert!(
        mean_rgb_diff(&base_png, &png_1d) > 20.0,
        "1D LUT must visibly shift colors"
    );

    // CLI replaces existing lut_id .cube content in place
    let replaced_cube = warm_bright_cube_1d("差替LUT");
    let replace_payload = json!({
        "project_path": project_path,
        "lut_id": "my_1d_lut",
        "cube_text": replaced_cube,
    })
    .to_string();
    let (rcode, _, rerr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "upsert_custom_lut",
        &replace_payload,
    ]);
    assert_eq!(rcode, 0, "CLI replace custom LUT failed: {rerr}");
    let after_replace = mcp.call_ok("inspect_project", json!({ "project_path": project_path }));
    assert_eq!(
        after_replace["timeline"]["custom_luts"]["my_1d_lut"]["title"],
        "差替LUT"
    );

    // Re-bind clip_a to my_swap_lut then delete my_swap_lut -> BOTH clip_a and clip_b cleared!
    mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "my_swap_lut",
            "cube_text": swap_cube,
            "apply_to_clip_id": "clip_a",
            "intensity": 1.0,
            "bypassed": false,
        }),
    );
    let del = mcp.call_ok(
        "delete_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "my_swap_lut",
        }),
    );
    assert!(del["timeline"]["custom_luts"].get("my_swap_lut").is_none());
    for cid in ["clip_a", "clip_b"] {
        assert!(
            del["timeline"]["clip_advanced_color"][cid]["lut"]["selected_lut_id"].is_null(),
            "deleting LUT must clear selected_lut_id on {cid}"
        );
    }
    let after_del_png = render_png(&mcp, &project_path, &dir.path("after_del.png"), 500);
    assert!(mean_rgb_diff(&base_png, &after_del_png) < 1.0);
    let after_del_mp4 = dir.path("after_del.mp4");
    export_mp4(&mcp, &project_path, &after_del_mp4);
    let after_del_mp4_frame = extract_mp4_frame_at_sec(&after_del_mp4, 0.5);
    assert!(
        psnr_rgb(&base_png, &after_del_mp4_frame) >= 26.0,
        "deleted LUT MP4 frame must revert to baseline"
    );

    // Undo/Redo delete
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let fresh = ShitateyaApp::with_in_memory_presets();
    let snap = fresh
        .open_project_from_path(&project_path, "reload")
        .unwrap();
    let tl = fresh.get_timeline(&snap.document.id).unwrap();
    assert!(tl.custom_luts.contains_key("my_swap_lut"));
    mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    let fresh2 = ShitateyaApp::with_in_memory_presets();
    let snap2 = fresh2
        .open_project_from_path(&project_path, "reload2")
        .unwrap();
    let tl2 = fresh2.get_timeline(&snap2.document.id).unwrap();
    assert!(!tl2.custom_luts.contains_key("my_swap_lut"));

    // Guard: reject deleting a LUT still referenced inside a compound clip!
    let guard_lut = swap_rb_cube_3d("保護テストLUT");
    mcp.call_ok(
        "upsert_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "nested_ref_lut",
            "cube_text": guard_lut,
            "apply_to_clip_id": "clip_a",
            "intensity": 1.0,
        }),
    );
    mcp.call_ok(
        "create_compound_clip",
        json!({
            "project_path": project_path,
            "compound_id": "cmp_with_lut",
            "name": "色表入り",
            "selections": [{ "track_id": "v1", "clip_id": "clip_a" }],
        }),
    );
    let protected_bytes = fs::read(&project_path).unwrap();
    let err_del_nested = mcp.call_err(
        "delete_custom_lut",
        json!({
            "project_path": project_path,
            "lut_id": "nested_ref_lut",
        }),
    );
    assert_japanese_error_no_english_leak(&err_del_nested, "delete LUT referenced in compound");
    assert!(err_del_nested.contains("cmp_with_lut"));
    assert_eq!(fs::read(&project_path).unwrap(), protected_bytes);
}

#[test]
fn scenario_4_voice_cleanup_band_dsp_master_bypass_preset_overlay_and_idempotency() {
    let dir = ScratchDir::new("voice_cleanup");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path = create_basic_project(&dir, &mcp, "voice_demo");

    // 48kHz test WAV with 60Hz hum, 2800Hz clarity band, 6800Hz sibilance band
    let wav_in = dir.path("test_voice.wav");
    write_multitone_wav(
        &wav_in,
        48_000,
        0.8,
        &[(60.0, 0.30), (2_800.0, 0.25), (6_800.0, 0.25)],
    );
    let bg_png = dir.path("bg.png");
    write_solid_png(&bg_png, 160, 120, [30, 40, 60, 255]);

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "v_bg",
            "name": "背景",
            "source_path": bg_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 800,
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "id": "vo_1",
            "name": "テスト音声",
            "source_path": wav_in.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 800,
        }),
    );

    let (sr, base_samples) = export_wav_via_app(&project_path, &dir.path("base.wav"));
    let base_60 = dft_magnitude(&base_samples, sr, 60.0);
    let base_2800 = dft_magnitude(&base_samples, sr, 2_800.0);
    let base_6800 = dft_magnitude(&base_samples, sr, 6_800.0);
    assert!(base_60 > 0.01 && base_2800 > 0.01 && base_6800 > 0.01);

    // 1. Preset + explicit field override (room_hum_50hz overlaid with rumble_cut_hz: 120)
    let preset_res = mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "preset_id": "room_hum_50hz",
            "rumble_cut_hz": 120,
        }),
    );
    assert_eq!(preset_res["changed"], true);
    let spec = &preset_res["timeline"]["track_voice_cleanup"]["a_bgm"];
    assert_eq!(spec["hum_removal_mode"], "50hz_east_jp");
    assert_eq!(spec["rumble_cut_hz"], 120);

    let (_, hpf_samples) = export_wav_via_app(&project_path, &dir.path("hpf.wav"));
    let hpf_60 = dft_magnitude(&hpf_samples, sr, 60.0);
    assert!(
        hpf_60 < base_60 * 0.70,
        "rumble_cut_hz=120 must attenuate 60Hz: base={base_60} hpf={hpf_60}"
    );

    // 2. Disable HPF (rumble_cut_hz: 0) and apply 60Hz notch (60hz_west_jp)
    mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "rumble_cut_hz": 0,
            "hum_removal_mode": "60hz_west_jp",
            "voice_isolation_pct": 0.0,
            "de_esser_reduction_db": 0.0,
            "clarity_boost_db": 0.0,
        }),
    );
    let (_, notch_samples) = export_wav_via_app(&project_path, &dir.path("notch60.wav"));
    let notch_60 = dft_magnitude(&notch_samples, sr, 60.0);
    assert!(
        notch_60 < base_60 * 0.70,
        "60hz_west_jp notch must attenuate 60Hz: base={base_60} notch={notch_60}"
    );
    // Verify rumble_cut_hz: 0 actually disables HPF (with hum off, 60Hz recovers to baseline)
    mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "hum_removal_mode": "off",
        }),
    );
    let (_, hpf_off_samples) = export_wav_via_app(&project_path, &dir.path("hpf_off.wav"));
    let hpf_off_60 = dft_magnitude(&hpf_off_samples, sr, 60.0);
    assert!(
        (hpf_off_60 - base_60).abs() < base_60 * 0.05,
        "rumble_cut_hz=0 with hum off must recover 60Hz: base={base_60} off={hpf_off_60}"
    );

    // 3. De-esser (6.8kHz attenuation) + clarity boost (2.8kHz boost) via CLI apply
    let cli_dsp = json!({
        "project_path": project_path,
        "track_id": "a_bgm",
        "hum_removal_mode": "off",
        "de_esser_reduction_db": 8.0,
        "de_esser_freq_hz": 6800,
        "clarity_boost_db": 4.0,
    })
    .to_string();
    let (code, _out, stderr) = run_cli(&[
        "cli",
        "apply",
        &project_path,
        "set_track_voice_cleanup",
        &cli_dsp,
    ]);
    assert_eq!(code, 0, "CLI set_track_voice_cleanup failed: {stderr}");

    let (_, eq_samples) = export_wav_via_app(&project_path, &dir.path("eq.wav"));
    let eq_6800 = dft_magnitude(&eq_samples, sr, 6_800.0);
    let eq_2800 = dft_magnitude(&eq_samples, sr, 2_800.0);
    assert!(
        eq_6800 < base_6800 * 0.75,
        "de_esser_reduction_db=8 must attenuate 6.8kHz: base={base_6800} eq={eq_6800}"
    );
    assert!(
        eq_2800 > base_2800 * 1.15,
        "clarity_boost_db=4 must boost 2.8kHz: base={base_2800} eq={eq_2800}"
    );

    // Export MP4 with active voice cleanup
    export_mp4(&mcp, &project_path, &dir.path("voice_clean.mp4"));

    // 4. Bypassed=true matches baseline WAV within rounding tolerance
    mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "bypassed": true,
        }),
    );
    let (_, bypass_samples) = export_wav_via_app(&project_path, &dir.path("bypass.wav"));
    let max_diff = base_samples
        .iter()
        .zip(bypass_samples.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f64, f64::max);
    assert!(
        max_diff <= 1e-5,
        "bypassed voice cleanup must match baseline WAV: max_diff={max_diff}"
    );

    // 5. Idempotency check with NON-EMPTY Redo stack (ensure in-session Undo/Redo entry)
    mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "bypassed": false,
        }),
    );
    mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "bypassed": true,
        }),
    );
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    let pre_idem_bytes = fs::read(&project_path).unwrap();
    let idem = mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "bypassed": false,
        }),
    );
    assert_eq!(idem["changed"], false);
    assert_eq!(idem["can_redo"], true);
    assert_eq!(fs::read(&project_path).unwrap(), pre_idem_bytes);

    // 6. Setting all-default fields auto-removes key; clear: true on unset is idempotent
    let cleared = mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "enabled": false,
            "preset_id": "custom",
            "voice_isolation_pct": 0.0,
            "rumble_cut_hz": 0,
            "de_esser_reduction_db": 0.0,
            "de_esser_freq_hz": 6800,
            "hum_removal_mode": "off",
            "clarity_boost_db": 0.0,
            "bypassed": false,
        }),
    );
    assert!(cleared["timeline"]["track_voice_cleanup"]
        .get("a_bgm")
        .is_none());

    // Undo restores the previous entry; Redo removes it again; then clear: true on unset is idempotent
    let undone_clear = mcp.call_ok("undo_project", json!({ "project_path": project_path }));
    assert!(undone_clear["timeline"]["track_voice_cleanup"]
        .get("a_bgm")
        .is_some());
    let redone_clear = mcp.call_ok("redo_project", json!({ "project_path": project_path }));
    assert!(redone_clear["timeline"]["track_voice_cleanup"]
        .get("a_bgm")
        .is_none());
    let unset_bytes = fs::read(&project_path).unwrap();
    let clear_noop = mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "clear": true,
        }),
    );
    assert_eq!(clear_noop["changed"], false);
    assert_eq!(fs::read(&project_path).unwrap(), unset_bytes);
    mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "master",
            "enabled": true,
            "rumble_cut_hz": 120,
        }),
    );
    let (_, master_samples) = export_wav_via_app(&project_path, &dir.path("master.wav"));
    assert!(
        dft_magnitude(&master_samples, sr, 60.0) < base_60 * 0.70,
        "master bus voice cleanup must attenuate 60Hz"
    );

    // Explicit clear: true on an ACTIVE configured track ("master") removes it
    let cleared_active = mcp.call_ok(
        "set_track_voice_cleanup",
        json!({
            "project_path": project_path,
            "track_id": "master",
            "clear": true,
        }),
    );
    assert_eq!(cleared_active["changed"], true);
    assert!(cleared_active["timeline"]["track_voice_cleanup"]
        .get("master")
        .is_none());
    // Restore via undo so reload check verifies persistence
    mcp.call_ok("undo_project", json!({ "project_path": project_path }));

    // Reload persistence
    let fresh = ShitateyaApp::with_in_memory_presets();
    let snap = fresh
        .open_project_from_path(&project_path, "reload")
        .unwrap();
    let tl = fresh.get_timeline(&snap.document.id).unwrap();
    assert!(tl.track_voice_cleanup.contains_key("master"));
}

#[test]
fn scenario_5_strict_japanese_validation_non_destructive_mcp_and_cli() {
    let dir = ScratchDir::new("strict_validation");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let project_path = create_basic_project(&dir, &mcp, "val_demo");

    let red_png = dir.path("red.png");
    write_solid_png(&red_png, 64, 64, [200, 30, 30, 255]);
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "v_ok",
            "name": "OK",
            "source_path": red_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 1000,
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "v_other",
            "name": "Other",
            "source_path": red_png.to_string_lossy(),
            "start_ms": 1500,
            "duration_ms": 1000,
        }),
    );
    let tone_wav = dir.path("tone.wav");
    write_multitone_wav(&tone_wav, 48_000, 0.5, &[(440.0, 0.2)]);
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "id": "a_val",
            "name": "Audio",
            "source_path": tone_wav.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 500,
        }),
    );
    // Setup unselected overlap blocker on v1 & v2 for create_compound_clip host-track guard
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "id": "v2_left",
            "name": "V2L",
            "source_path": red_png.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 500,
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "id": "v2_right",
            "name": "V2R",
            "source_path": red_png.to_string_lossy(),
            "start_ms": 1500,
            "duration_ms": 1000,
        }),
    );
    let l1_id = add_solid_layer(&mcp, &project_path, "L1", "#112233");
    mcp.call_ok(
        "create_compound_clip",
        json!({
            "project_path": project_path,
            "compound_id": "cmp1",
            "name": "C1",
            "selections": [{ "track_id": "v1", "clip_id": "v_ok" }],
        }),
    );

    let baseline_bytes = fs::read(&project_path).unwrap();

    let invalid_cases: Vec<(&str, Value, &str)> = vec![
        // create_compound_clip
        (
            "create_compound_clip",
            json!({ "project_path": project_path, "selections": [] }),
            "empty selections",
        ),
        (
            "create_compound_clip",
            json!({ "project_path": project_path, "selections": [{ "track_id": "v1", "clip_id": "no_such" }] }),
            "missing clip",
        ),
        (
            "create_compound_clip",
            json!({ "project_path": project_path, "selections": [{ "track_id": "sub_1", "clip_id": "x" }] }),
            "subtitle track",
        ),
        (
            "create_compound_clip",
            json!({ "project_path": project_path, "compound_id": "v_other", "selections": [{ "track_id": "v1", "clip_id": "v_other" }] }),
            "compound_id collides with clip",
        ),
        (
            "create_compound_clip",
            json!({ "project_path": project_path, "compound_id": "compound://bad", "selections": [{ "track_id": "v1", "clip_id": "v_other" }] }),
            "compound:// id",
        ),
        (
            "create_compound_clip",
            json!({ "project_path": project_path, "selections": [{ "track_id": "v1", "clip_id": "cmp1" }] }),
            "2-level nesting rejected",
        ),
        (
            "create_compound_clip",
            json!({ "project_path": project_path, "selections": [{ "track_id": "v1", "clip_id": "v_other" }, { "track_id": "v2", "clip_id": "v2_left" }] }),
            "unselected overlap blocks all candidate hosts",
        ),
        // place_compound_clip_reference
        (
            "place_compound_clip_reference",
            json!({ "project_path": project_path, "compound_id": "missing_cmp", "target_track_id": "v1", "start_ms": 3000 }),
            "missing compound",
        ),
        (
            "place_compound_clip_reference",
            json!({ "project_path": project_path, "compound_id": "cmp1", "target_track_id": "v1", "clip_id": "cmp1", "start_ms": 3000 }),
            "clip_id collides with compound_id",
        ),
        (
            "place_compound_clip_reference",
            json!({ "project_path": project_path, "compound_id": "cmp1", "target_track_id": "v1", "clip_id": "v_other", "start_ms": 3000 }),
            "duplicate clip_id",
        ),
        (
            "place_compound_clip_reference",
            json!({ "project_path": project_path, "compound_id": "cmp1", "target_track_id": "a_bgm", "start_ms": 3000 }),
            "non-video target",
        ),
        (
            "place_compound_clip_reference",
            json!({ "project_path": project_path, "compound_id": "cmp1", "target_track_id": "v1", "start_ms": 1500 }),
            "overlap",
        ),
        (
            "place_compound_clip_reference",
            json!({ "project_path": project_path, "compound_id": "cmp1", "target_track_id": "v1", "start_ms": 4_294_967_296u64 }),
            "u32 overflow start_ms",
        ),
        // update_compound_nested_clip
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok" }),
            "no update fields",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "name": null }),
            "null-only non-nullable field",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "transform": { "unknown_key": 1.0 } }),
            "transform unknown key",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "transform": { "zoom": 99.0 } }),
            "transform zoom out of range",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "adjustment": { "exposure": 99.0 } }),
            "adjustment exposure out of range",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "source_path": "compound://cmp1" }),
            "nested compound://",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "duration_ms": 0 }),
            "zero duration",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "duration_ms": 4_294_967_296u64 }),
            "u32 overflow duration",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "volume_db": 999.0 }),
            "out of range volume_db",
        ),
        (
            "update_compound_nested_clip",
            json!({ "project_path": project_path, "compound_id": "cmp1", "track_id": "v1", "clip_id": "v_ok", "fit_mode": "stretch_bad" }),
            "bad fit_mode",
        ),
        // manage_compound_clip
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "bogus", "compound_id": "cmp1" }),
            "bad action",
        ),
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "inspect_usages", "compound_id": "cmp1", "track_id": "v1" }),
            "inspect conflicting arg",
        ),
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "decompose", "track_id": "v1", "clip_id": "v_other", "compound_id": "cmp1" }),
            "decompose conflicting arg",
        ),
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "unlink", "track_id": "v1", "clip_id": "v_other" }),
            "unlink non-compound",
        ),
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "unlink", "track_id": "v1", "clip_id": "cmp1", "compound_id": "cmp1" }),
            "unlink conflicting compound_id",
        ),
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "decompose", "track_id": "v1", "clip_id": "v_other" }),
            "decompose non-compound",
        ),
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "inspect_usages", "compound_id": "missing_cmp" }),
            "inspect missing compound",
        ),
        // set_layer_mask_options
        (
            "set_layer_mask_options",
            json!({ "project_path": project_path, "layer_id": l1_id }),
            "mask no fields",
        ),
        (
            "set_layer_mask_options",
            json!({ "project_path": project_path, "layer_id": "missing_l", "mask_disabled": true }),
            "missing layer",
        ),
        // upsert_custom_lut
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": " ", "cube_text": swap_rb_cube_3d("t") }),
            "blank lut_id",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "title": "   ", "cube_text": swap_rb_cube_3d("t") }),
            "explicit blank title",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "cube_text": "NOT A CUBE FILE" }),
            "invalid cube syntax",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "cube_text": "LUT_3D_SIZE 2\n0 0 0\n" }),
            "wrong cube row count",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "cube_text": "DOMAIN_MIN 1 1 1\nDOMAIN_MAX 0 0 0\nLUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n" }),
            "invalid domain min >= max",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "kodak-2383", "cube_text": swap_rb_cube_3d("clash") }),
            "builtin lut collision",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "cube_text": swap_rb_cube_3d("t"), "intensity": 0.5 }),
            "intensity without clip",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "cube_text": swap_rb_cube_3d("t"), "apply_to_clip_id": "v_ok" }),
            "apply to nested clip",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "cube_text": swap_rb_cube_3d("t"), "apply_to_clip_id": "a_val" }),
            "apply to non-video clip",
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "ok", "cube_text": swap_rb_cube_3d("t"), "apply_to_clip_id": "v_other", "intensity": 1.5 }),
            "intensity out of range",
        ),
        // delete_custom_lut
        (
            "delete_custom_lut",
            json!({ "project_path": project_path, "lut_id": "missing_lut" }),
            "delete missing lut",
        ),
        (
            "delete_custom_lut",
            json!({ "project_path": project_path, "lut_id": "kodak-2383" }),
            "delete builtin lut",
        ),
        // set_track_voice_cleanup
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "missing_t", "rumble_cut_hz": 80 }),
            "missing track",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "sub_1", "rumble_cut_hz": 80 }),
            "subtitle track",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "clear": true, "rumble_cut_hz": 80 }),
            "clear conflict",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm" }),
            "no fields",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "rumble_cut_hz": null }),
            "null-only field",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "preset_id": "unknown_preset" }),
            "bad preset",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "rumble_cut_hz": 10 }),
            "rumble_cut_hz 10",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "rumble_cut_hz": 4_294_967_296u64 }),
            "rumble_cut_hz u32 overflow",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "de_esser_freq_hz": 2000 }),
            "de_esser_freq_hz low",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "de_esser_freq_hz": 4_294_967_296u64 }),
            "de_esser_freq_hz overflow",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "hum_removal_mode": "120hz" }),
            "bad hum mode",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "voice_isolation_pct": 150.0 }),
            "isolation out of range",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "de_esser_reduction_db": 20.0 }),
            "de_esser out of range",
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "a_bgm", "clarity_boost_db": 10.0 }),
            "clarity out of range",
        ),
    ];

    for (tool, args, label) in invalid_cases {
        let err = mcp.call_err(tool, args);
        assert_japanese_error_no_english_leak(&err, &format!("{tool} ({label})"));
        assert_eq!(
            fs::read(&project_path).unwrap(),
            baseline_bytes,
            "{tool} ({label}) must not mutate .sht"
        );
    }

    // CLI non-zero exit + Japanese error + .sht unchanged for all 4 feature areas
    let cli_invalid_cases = [
        (
            "manage_compound_clip",
            json!({ "project_path": project_path, "action": "inspect_usages", "compound_id": "no_cmp" }),
        ),
        (
            "set_layer_mask_options",
            json!({ "project_path": project_path, "layer_id": "no_layer", "mask_disabled": true }),
        ),
        (
            "upsert_custom_lut",
            json!({ "project_path": project_path, "lut_id": "bad", "cube_text": "BROKEN" }),
        ),
        (
            "set_track_voice_cleanup",
            json!({ "project_path": project_path, "track_id": "sub_1", "rumble_cut_hz": 80 }),
        ),
    ];
    for (tool, args) in cli_invalid_cases {
        let s = args.to_string();
        let (code, parsed, stderr) = run_cli(&["cli", "apply", &project_path, tool, &s]);
        assert_ne!(code, 0, "CLI {tool} must exit non-zero on invalid input");
        let combined = format!("{stderr} {}", parsed["error"].as_str().unwrap_or(""));
        assert_japanese_error_no_english_leak(&combined, &format!("CLI {tool}"));
        assert_eq!(
            fs::read(&project_path).unwrap(),
            baseline_bytes,
            "CLI {tool} must not mutate .sht"
        );
    }
}
