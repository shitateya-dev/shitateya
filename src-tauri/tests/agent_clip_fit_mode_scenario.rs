//! 利用者シナリオ: AI エージェントに「重ねた写真も横向きの映像も画面いっぱいに」と頼む（Issue #65）
//!
//! 正本は `docs/system/scenarios/agent-clip-fit-mode.md`。AI エージェントが実際に使う MCP の
//! 入口（`tools/call`）から通し、確認用静止画と書き出した動画の端の画素がどの素材の色かで、
//! 「画面いっぱい」「全体表示」が指定どおりに効いたことを確かめる。

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

const RED: [u8; 3] = [255, 0, 0];
const GREEN: [u8; 3] = [0, 255, 0];
const BLUE: [u8; 3] = [0, 0, 255];
const YELLOW: [u8; 3] = [255, 255, 0];
const MAGENTA: [u8; 3] = [255, 0, 255];
const W: u32 = 1080;
const H: u32 = 1920;
/// 「覆われている」の確認点（端から 3px 内側）。
const TOP: (u32, u32) = (W / 2, 3);
const BOTTOM: (u32, u32) = (W / 2, H - 3);
/// 「余白がある（下が見えている）」の確認点（端から 40px 内側。圧縮のにじみを避ける）。
const TOP_MARGIN: (u32, u32) = (W / 2, 40);
const BOTTOM_MARGIN: (u32, u32) = (W / 2, H - 40);
const CENTER: (u32, u32) = (W / 2, H / 2);

/// MCP の 1 接続ぶん（= エージェントの 1 セッション）。開き直しはアプリごと作り直して表す。
struct AgentSession {
    app: ShitateyaApp,
}

impl AgentSession {
    fn connect() -> Self {
        Self {
            app: ShitateyaApp::new(),
        }
    }

    fn send(&self, name: &str, args: Value) -> Value {
        let req = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        McpSession::new(&self.app)
            .handle_line(&req.to_string())
            .expect("MCP responds")
    }

    fn call(&self, name: &str, args: Value) -> Value {
        let resp = self.send(name, args);
        assert_eq!(
            resp["result"]["isError"], false,
            "tool {name} failed: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    }

    fn call_err(&self, name: &str, args: Value) -> String {
        let resp = self.send(name, args);
        assert_eq!(
            resp["result"]["isError"], true,
            "tool {name} should fail: {resp}"
        );
        resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }
}

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn run_ffmpeg(args: &[&str]) {
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-y"])
        .args(args)
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success(),
        "ffmpeg {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// 横長（1280×720）の単色素材。`marker` があれば左上の角に紫の目印を入れる。
fn make_media(dir: &Path, name: &str, color: &str, marker: bool, video: bool) -> String {
    let path = dir.join(name);
    let mut vf = String::from("null");
    if marker {
        vf = "drawbox=x=0:y=0:w=200:h=200:color=0xFF00FF:t=fill".to_string();
    }
    let src = format!("color=c={color}:s=1280x720:r=30:d=2");
    if video {
        run_ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            &src,
            "-vf",
            &vf,
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv444p",
            "-crf",
            "10",
            path.to_str().unwrap(),
        ]);
    } else {
        run_ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            &src,
            "-vf",
            &vf,
            "-frames:v",
            "1",
            path.to_str().unwrap(),
        ]);
    }
    path.to_string_lossy().to_string()
}

/// 画像または動画の `time_sec` 地点の (x, y) の画素（RGB）を読む。
fn pixel(media: &str, time_sec: Option<f64>, (x, y): (u32, u32)) -> [u8; 3] {
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    if let Some(t) = time_sec {
        cmd.args(["-ss", &format!("{t:.3}")]);
    }
    let out = cmd
        .args([
            "-i",
            media,
            "-frames:v",
            "1",
            "-vf",
            &format!("scale={W}:{H},crop=4:4:{}:{},scale=1:1", x - 2, y - 2),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ])
        .output()
        .expect("ffmpeg runs");
    assert!(
        out.status.success() && out.stdout.len() >= 3,
        "pixel read failed for {media}"
    );
    [out.stdout[0], out.stdout[1], out.stdout[2]]
}

fn is_color(actual: [u8; 3], expected: [u8; 3]) -> bool {
    actual
        .iter()
        .zip(expected.iter())
        .all(|(a, e)| (i16::from(*a) - i16::from(*e)).abs() <= 40)
}

fn assert_at(media: &str, t: Option<f64>, at: (u32, u32), expected: [u8; 3], what: &str) {
    let got = pixel(media, t, at);
    assert!(
        is_color(got, expected),
        "{what} at {at:?}: expected ~{expected:?}, got {got:?}"
    );
}

fn assert_not_at(media: &str, t: Option<f64>, at: (u32, u32), color: [u8; 3], what: &str) {
    let got = pixel(media, t, at);
    assert!(
        !is_color(got, color),
        "{what} at {at:?}: should not be {color:?}, got {got:?}"
    );
}

/// 目印（紫）が四隅のどこに出たか。
fn marker_corner(media: &str, t: Option<f64>) -> &'static str {
    let corners = [
        ("top_left", (120, 120)),
        ("top_right", (W - 120, 120)),
        ("bottom_left", (120, H - 120)),
        ("bottom_right", (W - 120, H - 120)),
    ];
    corners
        .iter()
        .find(|(_, at)| is_color(pixel(media, t, *at), MAGENTA))
        .map_or("none", |(name, _)| name)
}

fn clip_in(bundle: &Value, clip_id: &str) -> Value {
    bundle["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .flat_map(|t| t["clips"].as_array().cloned().unwrap_or_default())
        .find(|c| c["id"] == clip_id)
        .unwrap_or_else(|| panic!("clip {clip_id} exists"))
}

fn track_in(bundle: &Value, track_id: &str) -> Value {
    bundle["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .find(|t| t["id"] == track_id)
        .cloned()
        .unwrap_or_else(|| panic!("track {track_id} exists"))
}

fn scratch_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("shitateya_agent_fit_mode_{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("scratch dir");
    dir
}

#[test]
fn agent_chooses_cover_or_contain_per_track_and_per_clip() {
    if !ffmpeg_available() {
        eprintln!("SKIPPED (not verified): ffmpeg is not installed, so frames cannot be inspected");
        return;
    }
    let dir = scratch_dir();
    let project = dir.join("vertical.sht").to_string_lossy().to_string();
    let video_a = make_media(&dir, "a_red.mp4", "red", false, true);
    let photo_b = make_media(&dir, "b_green.png", "0x00FF00", false, false);
    let video_c = make_media(&dir, "c_yellow_marker.mp4", "yellow", true, true);
    let photo_d = make_media(&dir, "d_blue.png", "blue", false, false);
    let out = |name: &str| dir.join(name).to_string_lossy().to_string();

    let agent = AgentSession::connect();
    let still = |agent: &AgentSession, ms: u32, name: &str| {
        let path = out(name);
        agent.call(
            "render_timeline_frame",
            json!({ "project_path": project, "time_ms": ms, "output_path": path }),
        );
        path
    };
    let export = |agent: &AgentSession, name: &str| {
        let path = out(name);
        agent.call(
            "export_video",
            json!({ "project_path": project, "output_path": path }),
        );
        path
    };
    let add = |agent: &AgentSession, track: &str, id: &str, src: &str, start: u32, extra: Value| {
        let mut args = json!({
            "project_path": project, "track_id": track, "placement_mode": "exact",
            "id": id, "name": id, "source_path": src, "start_ms": start, "duration_ms": 2000
        });
        if let (Some(base), Some(more)) = (args.as_object_mut(), extra.as_object()) {
            base.extend(more.clone());
        }
        agent.call("add_timeline_clip", args)
    };

    // 1〜2. 下の段に動画 A、上の段に写真 B。自動判定では A が画面いっぱい、B は全体表示
    agent.call(
        "create_project",
        json!({ "project_path": project, "name": "縦型", "width": W, "height": H, "fps": 30 }),
    );
    add(&agent, "v1", "clip_a", &video_a, 0, json!({}));
    add(&agent, "v2", "photo_b", &photo_b, 0, json!({}));
    let auto_still = still(&agent, 1000, "auto_1s.png");
    assert_at(&auto_still, None, CENTER, GREEN, "auto: photo B centre");
    assert_at(
        &auto_still,
        None,
        TOP_MARGIN,
        RED,
        "auto: photo B letterbox shows clip A (top)",
    );
    assert_at(
        &auto_still,
        None,
        BOTTOM_MARGIN,
        RED,
        "auto: photo B letterbox shows clip A (bottom)",
    );

    // 変更前の版で保存したファイル（表示のしかたの項目なし）を開いても見え方は同じ
    let legacy = out("legacy.sht");
    let fixture = include_str!("fixtures/legacy_before_fit_mode.sht")
        .replace("__VIDEO_A__", &video_a)
        .replace("__PHOTO_B__", &photo_b);
    std::fs::write(&legacy, fixture).expect("write legacy");
    let legacy_agent = AgentSession::connect();
    let legacy_still = out("legacy_1s.png");
    legacy_agent.call(
        "render_timeline_frame",
        json!({ "project_path": legacy, "time_ms": 1000, "output_path": legacy_still }),
    );
    assert_at(
        &legacy_still,
        None,
        TOP_MARGIN,
        RED,
        "legacy file keeps auto contain on v2",
    );
    assert_at(
        &legacy_still,
        None,
        TOP,
        RED,
        "legacy file keeps auto cover on v1",
    );
    assert_at(
        &legacy_still,
        None,
        CENTER,
        GREEN,
        "legacy file still shows photo B",
    );

    // 3〜4. 上の段を「画面いっぱい」に
    let covered = agent.call(
        "set_track_state",
        json!({ "project_path": project, "track_id": "v2", "default_fit_mode": "cover" }),
    );
    assert_eq!(track_in(&covered, "v2")["default_fit_mode"], "cover");
    let cover_still = still(&agent, 1000, "track_cover_1s.png");
    for (at, what) in [(TOP, "top"), (BOTTOM, "bottom"), (CENTER, "centre")] {
        assert_at(
            &cover_still,
            None,
            at,
            GREEN,
            &format!("track cover still {what}"),
        );
    }

    // 5. 横向きに撮った動画 C を 90 度回転して置く。自動判定では全体表示（上下に余白）
    add(
        &agent,
        "v1",
        "clip_c",
        &video_c,
        2000,
        json!({ "transform": { "rotation_deg": 90.0 } }),
    );
    let rotated_auto = still(&agent, 3000, "rotated_auto_3s.png");
    assert_not_at(
        &rotated_auto,
        None,
        TOP_MARGIN,
        YELLOW,
        "rotated auto: top margin",
    );
    assert_at(&rotated_auto, None, CENTER, YELLOW, "rotated auto: centre");

    // 6. 動画 C だけを「画面いっぱい」に。回転した後の向きで画面を覆う
    let c_cover = agent.call(
        "set_clip_fit_mode",
        json!({ "project_path": project, "clip_id": "clip_c", "fit_mode": "cover" }),
    );
    assert_eq!(clip_in(&c_cover, "clip_c")["fit_mode"], "cover");
    let rotated_cover = still(&agent, 3000, "rotated_cover_3s.png");
    for (at, what) in [(TOP, "top"), (BOTTOM, "bottom"), (CENTER, "centre")] {
        assert_at(
            &rotated_cover,
            None,
            at,
            YELLOW,
            &format!("rotated cover still {what}"),
        );
    }
    assert_eq!(
        marker_corner(&rotated_cover, None),
        "top_right",
        "positive rotation is clockwise in the still"
    );

    // 迷い: 上の段の写真 D は全体表示にしたい（素材の指定が段の指定より優先）
    add(&agent, "v2", "photo_d", &photo_d, 2000, json!({}));
    let d_contain = agent.call(
        "set_clip_fit_mode",
        json!({ "project_path": project, "clip_id": "photo_d", "fit_mode": "contain" }),
    );
    assert_eq!(clip_in(&d_contain, "photo_d")["fit_mode"], "contain");
    let d_still = still(&agent, 3000, "photo_d_contain_3s.png");
    assert_at(&d_still, None, CENTER, BLUE, "photo D centre");
    assert_at(
        &d_still,
        None,
        TOP_MARGIN,
        YELLOW,
        "photo D letterbox shows covered clip C",
    );

    // 書き出した動画でも静止画と同じ見え方・同じ向き
    let video = export(&agent, "mixed.mp4");
    for (at, what) in [(TOP, "top"), (BOTTOM, "bottom"), (CENTER, "centre")] {
        assert_at(
            &video,
            Some(1.0),
            at,
            GREEN,
            &format!("export @1s track cover {what}"),
        );
    }
    assert_at(&video, Some(3.0), CENTER, BLUE, "export @3s photo D centre");
    assert_at(
        &video,
        Some(3.0),
        TOP_MARGIN,
        YELLOW,
        "export @3s clip C covers behind photo D",
    );
    assert_at(
        &video,
        Some(3.0),
        BOTTOM,
        YELLOW,
        "export @3s clip C covers bottom",
    );
    assert_eq!(
        marker_corner(&video, Some(3.0)),
        "top_right",
        "positive rotation is clockwise in the export"
    );

    // 7. 45 度回転でも「画面いっぱい」なら四隅まで覆う
    agent.call(
        "remove_timeline_clip",
        json!({ "project_path": project, "track_id": "v2", "clip_id": "photo_d" }),
    );
    agent.call(
        "update_clip_transform",
        json!({ "project_path": project, "track_id": "v1", "clip_id": "clip_c", "transform": { "rotation_deg": 45.0 } }),
    );
    let tilted = still(&agent, 3000, "tilted_cover_3s.png");
    let tilted_video = export(&agent, "tilted.mp4");
    for at in [(3, 3), (W - 3, 3), (3, H - 3), (W - 3, H - 3)] {
        assert_at(&tilted, None, at, YELLOW, "45deg cover still corner");
        assert_at(
            &tilted_video,
            Some(3.0),
            at,
            YELLOW,
            "45deg cover export corner",
        );
    }

    // 縮小（ズーム 0.8）した写真の「画面いっぱい」は縮小した枠を覆い、外側の余白は残る
    agent.call(
        "update_clip_transform",
        json!({ "project_path": project, "track_id": "v2", "clip_id": "photo_b", "transform": { "zoom": 0.8 } }),
    );
    let zoomed = still(&agent, 1000, "zoomed_cover_1s.png");
    let frame_top = (f64::from(H) * 0.1) as u32;
    assert_at(
        &zoomed,
        None,
        (W / 2, frame_top + 3),
        GREEN,
        "zoomed cover fills its shrunken frame",
    );
    assert_at(
        &zoomed,
        None,
        (W / 2, frame_top - 20),
        RED,
        "outside the shrunken frame, clip A shows",
    );

    // 「おまかせ」に戻すと自動判定へ戻る
    agent.call(
        "update_clip_transform",
        json!({ "project_path": project, "track_id": "v2", "clip_id": "photo_b", "transform": { "zoom": 1.0 } }),
    );
    agent.call(
        "update_clip_transform",
        json!({ "project_path": project, "track_id": "v1", "clip_id": "clip_c", "transform": { "rotation_deg": 90.0 } }),
    );
    let c_auto = agent.call(
        "set_clip_fit_mode",
        json!({ "project_path": project, "clip_id": "clip_c", "fit_mode": "auto" }),
    );
    assert!(clip_in(&c_auto, "clip_c")["fit_mode"].is_null());
    let v2_auto = agent.call(
        "set_track_state",
        json!({ "project_path": project, "track_id": "v2", "default_fit_mode": "auto" }),
    );
    assert!(track_in(&v2_auto, "v2")["default_fit_mode"].is_null());
    let back_to_auto = still(&agent, 1000, "back_to_auto_1s.png");
    assert_at(
        &back_to_auto,
        None,
        TOP_MARGIN,
        RED,
        "track auto restores contain for photo B",
    );
    let back_c = still(&agent, 3000, "back_to_auto_3s.png");
    assert_not_at(
        &back_c,
        None,
        TOP_MARGIN,
        YELLOW,
        "clip auto restores contain for rotated clip C",
    );

    // 失敗: 存在しない表示のしかた・存在しないクリップは保存ファイルを変えない
    agent.call(
        "set_clip_fit_mode",
        json!({ "project_path": project, "clip_id": "clip_c", "fit_mode": "cover" }),
    );
    let saved_before = std::fs::read_to_string(&project).expect("read sht");
    let bad_mode = agent.call_err(
        "set_clip_fit_mode",
        json!({ "project_path": project, "clip_id": "clip_c", "fit_mode": "stretch" }),
    );
    assert!(
        bad_mode.contains("cover") && bad_mode.contains("contain"),
        "{bad_mode}"
    );
    let bad_clip = agent.call_err(
        "set_clip_fit_mode",
        json!({ "project_path": project, "clip_id": "nope", "fit_mode": "cover" }),
    );
    assert!(bad_clip.contains("nope"), "{bad_clip}");
    let bad_track = agent.call_err(
        "set_track_state",
        json!({ "project_path": project, "track_id": "v2", "default_fit_mode": "stretch" }),
    );
    assert!(bad_track.contains("cover"), "{bad_track}");
    assert_eq!(
        std::fs::read_to_string(&project).expect("read sht"),
        saved_before
    );

    // 開き直しても指定が残り、同じ見え方
    let reopened = AgentSession::connect();
    let inspected = reopened.call("inspect_project", json!({ "project_path": project }));
    assert_eq!(clip_in(&inspected, "clip_c")["fit_mode"], "cover");
    let reopened_still = still(&reopened, 3000, "reopened_3s.png");
    assert_at(
        &reopened_still,
        None,
        TOP,
        YELLOW,
        "reopened: clip C still covers",
    );
}
