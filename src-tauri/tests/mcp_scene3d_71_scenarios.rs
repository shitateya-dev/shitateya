//! 利用者シナリオ: AI エージェント（MCP）経由での 3D モデル配置・Photo 書き出し・
//! 「モデルをもう一周回して、最後は正面で止めて」のその場更新＆MP4 再書き出し（Issue #71）

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::timeline::adapters::FfmpegVideoExporter;
use shitateya_core::media_binaries::{media_command, MediaBinary};
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp71_{label}_{}_{seq}",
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

fn build_asymmetric_product_glb() -> Vec<u8> {
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u16> = Vec::new();

    let mut push_box = |min: [f32; 3], max: [f32; 3]| {
        let base = positions.len() as u16;
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        positions.extend_from_slice(&[
            [x0, y0, z1],
            [x1, y0, z1],
            [x1, y1, z1],
            [x0, y1, z1],
            [x0, y0, z0],
            [x1, y0, z0],
            [x1, y1, z0],
            [x0, y1, z0],
        ]);
        let faces: [[u16; 6]; 6] = [
            [0, 1, 2, 0, 2, 3],
            [5, 4, 7, 5, 7, 6],
            [4, 0, 3, 4, 3, 7],
            [1, 5, 6, 1, 6, 2],
            [3, 2, 6, 3, 6, 7],
            [4, 5, 1, 4, 1, 0],
        ];
        for face in faces {
            for idx in face {
                indices.push(base + idx);
            }
        }
    };

    push_box([-1.15, -0.65, -0.28], [1.15, 0.65, 0.28]);
    push_box([0.55, 0.65, -0.18], [1.15, 1.25, 0.28]);

    let mut bin = Vec::new();
    let pos_offset = bin.len();
    for p in &positions {
        for c in p {
            bin.extend_from_slice(&c.to_le_bytes());
        }
    }
    let pos_len = bin.len() - pos_offset;

    let idx_offset = bin.len();
    for idx in &indices {
        bin.extend_from_slice(&idx.to_le_bytes());
    }
    let idx_len = bin.len() - idx_offset;
    while bin.len() % 4 != 0 {
        bin.push(0);
    }

    let json = format!(
        r#"{{
            "asset": {{"version": "2.0"}},
            "scene": 0,
            "scenes": [{{"nodes": [0]}}],
            "nodes": [{{"mesh": 0}}],
            "meshes": [{{
                "name": "McpProduct3D",
                "primitives": [{{
                    "attributes": {{"POSITION": 0}},
                    "indices": 1,
                    "mode": 4
                }}]
            }}],
            "buffers": [{{"byteLength": {}}}],
            "bufferViews": [
                {{"buffer": 0, "byteOffset": {pos_offset}, "byteLength": {pos_len}}},
                {{"buffer": 0, "byteOffset": {idx_offset}, "byteLength": {idx_len}}}
            ],
            "accessors": [
                {{"bufferView": 0, "componentType": 5126, "count": {}, "type": "VEC3"}},
                {{"bufferView": 1, "componentType": 5123, "count": {}, "type": "SCALAR"}}
            ]
        }}"#,
        bin.len(),
        positions.len(),
        indices.len()
    );

    let mut json_bytes = json.into_bytes();
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }

    let total_length = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut glb = Vec::with_capacity(total_length);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2_u32.to_le_bytes());
    glb.extend_from_slice(&(total_length as u32).to_le_bytes());
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534A_u32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942_u32.to_le_bytes());
    glb.extend_from_slice(&bin);
    glb
}

fn write_backdrop_png(path: &Path, width: u32, height: u32) {
    let mut img = RgbaImage::new(width, height);
    for y in 0..height {
        for x in 0..width {
            img.put_pixel(
                x,
                y,
                Rgba([
                    (20 + x * 30 / width.max(1)) as u8,
                    (55 + y * 80 / height.max(1)) as u8,
                    (130 + x * 60 / width.max(1)) as u8,
                    255,
                ]),
            );
        }
    }
    img.save_with_format(path, ImageFormat::Png)
        .expect("write backdrop png");
}

fn mean_rgb_diff(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut sum = 0.0_f64;
    let count = (a.width() as usize) * (a.height() as usize) * 3;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for c in 0..3 {
            sum += (f64::from(pa[c]) - f64::from(pb[c])).abs();
        }
    }
    sum / count.max(1) as f64
}

fn extract_video_frame_at_sec(mp4_path: &Path, time_sec: f64) -> RgbaImage {
    let output = media_command(MediaBinary::Ffmpeg)
        .expect("ffmpeg available")
        .args([
            "-v",
            "error",
            "-ss",
            &format!("{time_sec:.3}"),
            "-i",
            mp4_path.to_str().expect("mp4 path utf-8"),
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("run ffmpeg frame extract");
    assert!(
        output.status.success() && !output.stdout.is_empty(),
        "ffmpeg frame extract failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
        .expect("decode extracted frame")
        .to_rgba8()
}

/// クローズ条件 4:
/// MCP 経由で `.glb` を取り込み、`add_3d_layer`（Photo PNG/PSD 書き出し）、
/// `add_3d_timeline_clip`（360° 回転）、さらに `update_3d_clip_motion`
/// （「もう一周回して正面で止める」）を適用すると `.sht` に永続化され、
/// GUI 側で開き直しても即座に反映され、再書き出し MP4 にも新しい回転が反映される。
#[test]
fn scenario_mcp_3d_layer_and_update_3d_clip_motion_one_more_turn_front_stop() {
    let dir = ScratchDir::new("mcp_e2e");
    let project_path = dir.path_str("agent_3d_work.sht");
    let glb_path = dir.path("hero_model.glb");
    let bg_path = dir.path("bg.png");
    fs::write(&glb_path, build_asymmetric_product_glb()).expect("write glb");
    write_backdrop_png(&bg_path, 320, 180);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);

    // 1. tools/list in full exposure mode exposes 149 tools (146 catalog + 3 discovery meta-tools)
    let full_session = McpSession::with_exposure(
        &app,
        shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
    );
    let listed = full_session
        .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
        .expect("full tools/list responds");
    let tools = listed["result"]["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 149);
    for expected in [
        "add_3d_layer",
        "add_3d_timeline_clip",
        "update_3d_clip_motion",
    ] {
        assert!(
            tools.iter().any(|t| t["name"] == expected),
            "tools/list must expose '{expected}'"
        );
    }

    // 2. Create project and import GLB + background photo into media pool
    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "MCP 3D Showcase",
            "width": 320,
            "height": 180,
            "fps": 15
        }),
    );
    let media_resp = mcp.call_ok(
        "add_media_assets",
        json!({
            "project_path": project_path,
            "paths": [glb_path.to_string_lossy(), bg_path.to_string_lossy()]
        }),
    );
    let glb_asset_id = media_resp["project"]["media_pool"]
        .as_array()
        .expect("media_pool")
        .iter()
        .find(|a| a["kind"] == "model3d")
        .expect("model3d asset in media_pool")["id"]
        .as_str()
        .expect("asset id")
        .to_string();

    // 3. Add Photo background + Photo 3D layer via `add_3d_layer` using `asset_id`
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Background",
            "kind": "image",
            "source_path": bg_path.to_string_lossy()
        }),
    );
    let layer_resp = mcp.call_ok(
        "add_3d_layer",
        json!({
            "project_path": project_path,
            "name": "3D Hero Still",
            "asset_id": glb_asset_id,
            "rotation_deg": [12.0, 35.0, 0.0],
            "scale": 1.15,
            "lighting": { "ambient_intensity": 0.3, "key_light_intensity": 1.35 },
            "material": { "base_color_hex": "#22c55e", "metallic": 0.2, "roughness": 0.35 }
        }),
    );
    assert!(layer_resp["added_layer_id"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));

    let png_out = dir.path_str("photo_3d_mcp.png");
    let psd_out = dir.path_str("photo_3d_mcp.psd");
    mcp.call_ok(
        "export_image",
        json!({ "project_path": project_path, "output_path": png_out, "format": "png" }),
    );
    let psd_resp = mcp.call_ok(
        "export_psd",
        json!({ "project_path": project_path, "output_path": psd_out }),
    );
    let exported_png = image::open(&png_out).expect("open png").to_rgba8();
    let bg_img = image::open(&bg_path).expect("open bg").to_rgba8();
    assert!(mean_rgb_diff(&exported_png, &bg_img) > 5.0);
    let psd_bytes = fs::read(&psd_out).expect("read psd");
    assert_eq!(&psd_bytes[0..4], b"8BPS");
    assert_eq!(psd_resp["layer_count"], 2);

    // 4. Add background + keyframed 3D clip (1 full turn: 0 -> 360 deg) on Timeline
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "placement_mode": "exact",
            "id": "clip_bg",
            "name": "Backdrop",
            "source_path": bg_path.to_string_lossy(),
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );
    mcp.call_ok(
        "add_3d_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v2",
            "placement_mode": "exact",
            "id": "clip_3d_hero",
            "name": "Hero Spin",
            "asset_id": glb_asset_id,
            "start_ms": 0,
            "duration_ms": 2000,
            "yaw_start_deg": 0.0,
            "yaw_end_deg": 360.0,
            "easing": "linear",
            "material": { "base_color_hex": "#f59e0b" }
        }),
    );

    // Strict validation check: typo parameter must fail with "did you mean" without touching .sht
    let before_invalid = fs::read(&project_path).expect("read sht");
    let err = mcp.call_err(
        "update_3d_clip_motion",
        json!({
            "project_path": project_path,
            "clip_id": "clip_3d_hero",
            "add_yaw_degg": 360.0
        }),
    );
    assert!(err.contains("add_yaw_degg"));
    assert!(err.contains("add_yaw_deg"));
    assert_eq!(fs::read(&project_path).expect("read sht"), before_invalid);

    if FfmpegVideoExporter::is_ffmpeg_available() {
        let mp4_before = dir.path("spin_1turn.mp4");
        mcp.call_ok(
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": mp4_before.to_string_lossy(),
                "width": 320,
                "height": 180,
                "fps": 15
            }),
        );

        // 5. User asks AI agent: "モデルをもう一周回して、最後は正面で止めて"
        let updated = mcp.call_ok(
            "update_3d_clip_motion",
            json!({
                "project_path": project_path,
                "clip_id": "clip_3d_hero",
                "add_yaw_deg": 360.0,
                "stop_facing_front": true,
                "easing": "linear"
            }),
        );
        let kfs = updated["timeline"]["clip_model3d"]["clip_3d_hero"]["transform_keyframes"]
            .as_array()
            .expect("transform_keyframes");
        let last_rot = kfs.last().expect("last kf")["rotation_deg"]
            .as_array()
            .expect("rotation_deg");
        assert!((last_rot[0].as_f64().unwrap() - 0.0).abs() < 1e-6);
        assert!((last_rot[1].as_f64().unwrap() - 720.0).abs() < 1e-6);
        assert!((last_rot[2].as_f64().unwrap() - 0.0).abs() < 1e-6);

        // Verify a separate GUI-side ShitateyaApp opening the persisted .sht sees the 720° update immediately
        let gui_app = ShitateyaApp::with_in_memory_presets();
        let gui_snap = gui_app
            .open_project_from_path(&project_path, "gui")
            .expect("gui opens agent-updated .sht");
        let gui_tl = gui_app
            .get_timeline(&gui_snap.document.id)
            .expect("gui timeline");
        let gui_spec = gui_tl
            .clip_model3d("clip_3d_hero")
            .expect("clip_model3d present on GUI");
        let final_eval = gui_spec.evaluate_transform_at_ms(2_000.0);
        assert!((final_eval.rotation_deg[1] - 720.0).abs() < 1e-6);

        // Re-export MP4 after updating to 2 turns (720°) and verify mid-clip visibly differs!
        // At t=0.5s: 1-turn clip is at yaw=90° (side-on), whereas 2-turn clip is at yaw=180° (back-facing, wide)!
        let mp4_after = dir.path("spin_2turns_front.mp4");
        mcp.call_ok(
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": mp4_after.to_string_lossy(),
                "width": 320,
                "height": 180,
                "fps": 15
            }),
        );

        let frame_before_mid = extract_video_frame_at_sec(&mp4_before, 0.5);
        let frame_after_mid = extract_video_frame_at_sec(&mp4_after, 0.5);
        let mid_diff = mean_rgb_diff(&frame_before_mid, &frame_after_mid);
        assert!(
            mid_diff > 4.0,
            "Re-exported MP4 after 'one more full turn' must visibly differ at t=0.5s (diff={mid_diff:.2})"
        );
    }
}
