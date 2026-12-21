//! 利用者シナリオ: MCP・CLI の入口から書き出しても、欠損素材や無音動画の振る舞いが一致する（Issue #86・#211）

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::{run_cli, McpSession};

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_mcp_export_guard_{label}_{}_{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("workspace root");
        let root = fs::canonicalize(&root).unwrap_or(root);
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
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

fn write_png(path: &Path, rgba: [u8; 4]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("png dir");
    }
    RgbaImage::from_pixel(64, 36, Rgba(rgba))
        .save_with_format(path, ImageFormat::Png)
        .expect("write png");
}

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn generate_silent_video(path: &Path) {
    let out = Command::new("ffmpeg")
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x1155aa:s=160x90:r=24:d=1.2",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            path.to_str().expect("utf8"),
        ])
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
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
            .expect("mcp response");
        parsed["result"].clone()
    }

    fn call_ok(&self, name: &str, args: Value) -> Value {
        let res = self.call_raw(name, args);
        assert_eq!(res["isError"], false, "{name} should succeed: {res}");
        res["structuredContent"].clone()
    }

    fn call_err(&self, name: &str, args: Value) -> String {
        let res = self.call_raw(name, args);
        assert_eq!(res["isError"], true, "{name} should fail: {res}");
        res["content"][0]["text"].as_str().unwrap_or("").to_string()
    }
}

#[test]
fn scenario_mcp_and_cli_reject_missing_assets_and_recover_after_relink() {
    let ws = Workspace::new("mcp_cli_guard");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = Mcp::new(&app);

    let sht = ws.path("work/project.sht");
    let p = s(&sht);
    let missing_photo = ws.path("old/missing_hero.png");
    let moved_photo = ws.path("relocated/missing_hero.png");
    write_png(&moved_photo, [240, 120, 30, 255]);

    mcp.call_ok(
        "create_project",
        json!({ "project_path": p, "name": "MCP欠損ガード", "width": 64, "height": 36 }),
    );
    mcp.call_ok(
        "add_layer",
        json!({
            "project_path": p,
            "name": "主役写真",
            "kind": "image",
            "source_path": s(&missing_photo)
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": p,
            "track_id": "v1",
            "id": "c_hero",
            "name": "主役カット",
            "source_path": s(&missing_photo),
            "start_ms": 0,
            "duration_ms": 1_000,
            "placement_mode": "exact"
        }),
    );

    // 1. MCP export_image: 欠損レイヤーがあるときは isError: true で日本語案内・出力なし
    let bad_png = ws.path("bad_photo.png");
    let img_err = mcp.call_err(
        "export_image",
        json!({ "project_path": p, "output_path": s(&bad_png) }),
    );
    assert!(
        img_err.contains("見つからない画像ファイル")
            && img_err.contains("主役写真")
            && img_err.contains(&s(&missing_photo)),
        "MCP export_image error must name missing layer & path in Japanese: {img_err}"
    );
    assert!(
        !bad_png.exists(),
        "MCP export_image must not emit PNG on error"
    );

    // 2. CLI export-image: 非 0 終了・出力なし
    let cli_bad_png = ws.path("cli_bad_photo.png");
    let cli_img_code = run_cli(&["export-image".to_string(), p.clone(), s(&cli_bad_png)]);
    assert_ne!(
        cli_img_code, 0,
        "CLI export-image must fail on missing layer image"
    );
    assert!(!cli_bad_png.exists());

    // 3. MCP export_video: 全素材欠損でも isError: true（executed_ffmpeg: false の偽成功禁止）・出力なし
    let bad_mp4 = ws.path("bad_video.mp4");
    let vid_err = mcp.call_err(
        "export_video",
        json!({ "project_path": p, "output_path": s(&bad_mp4), "quality": "draft" }),
    );
    assert!(
        vid_err.contains("見つからない素材")
            && vid_err.contains("主役カット")
            && vid_err.contains(&s(&missing_photo))
            && vid_err.contains("作成されていません"),
        "MCP export_video error must name missing clip & path in Japanese: {vid_err}"
    );
    assert!(
        !bad_mp4.exists(),
        "MCP export_video must not emit MP4 on error"
    );

    // 4. CLI export-video: 非 0 終了・出力なし
    let cli_bad_mp4 = ws.path("cli_bad_video.mp4");
    let cli_vid_code = run_cli(&[
        "export-video".to_string(),
        p.clone(),
        s(&cli_bad_mp4),
        "--quality".to_string(),
        "draft".to_string(),
    ]);
    assert_ne!(
        cli_vid_code, 0,
        "CLI export-video must fail on missing clip asset"
    );
    assert!(!cli_bad_mp4.exists());

    // 5. relink_missing_assets で正しいファイルへつなぎ直すと、静止画も動画も正しく書き出せる
    mcp.call_ok(
        "relink_missing_assets",
        json!({
            "project_path": p,
            "replacements": [{ "from": s(&missing_photo), "to": s(&moved_photo) }]
        }),
    );

    let ok_png = ws.path("relinked_photo.png");
    mcp.call_ok(
        "export_image",
        json!({ "project_path": p, "output_path": s(&ok_png) }),
    );
    let img = image::open(&ok_png)
        .expect("decode relinked png")
        .to_rgba8();
    assert_eq!(img.get_pixel(32, 18).0, [240, 120, 30, 255]);

    if ffmpeg_available() {
        // 無音動画クリップを追加しても書き出しが成功する
        let silent_mp4 = ws.path("relocated/silent_clip.mp4");
        generate_silent_video(&silent_mp4);
        mcp.call_ok(
            "add_timeline_clip",
            json!({
                "project_path": p,
                "track_id": "v1",
                "id": "c_silent",
                "name": "無音録画",
                "source_path": s(&silent_mp4),
                "start_ms": 1_000,
                "duration_ms": 1_000,
                "placement_mode": "exact"
            }),
        );

        let ok_mp4 = ws.path("relinked_video.mp4");
        let exported = mcp.call_ok(
            "export_video",
            json!({ "project_path": p, "output_path": s(&ok_mp4), "quality": "draft" }),
        );
        assert_eq!(exported["executed_ffmpeg"], true, "{exported}");
        let bytes = fs::read(&ok_mp4).expect("relinked MP4 exists");
        assert!(bytes.len() > 512);
        assert_eq!(&bytes[4..8], b"ftyp");
    }
}
