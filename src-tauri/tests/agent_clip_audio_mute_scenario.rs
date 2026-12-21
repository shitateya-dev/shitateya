//! 利用者シナリオ: AI エージェントに「この動画の音だけ消して」と頼む（Issue #60）
//!
//! 正本は `docs/system/scenarios/agent-clip-audio-mute.md`。AI エージェントが実際に使う
//! MCP の入口（`tools/list` / `tools/call`）から通し、確認用静止画・書き出した動画の
//! 画素と音を FFmpeg で読み取って、映像が残り音だけが消えたことを確かめる。

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

const RED: [u8; 3] = [255, 0, 0];
const BLUE: [u8; 3] = [0, 0, 255];
const TONE_A_HZ: u32 = 440;
const TONE_B_HZ: u32 = 1000;
const TONE_BGM_HZ: u32 = 220;

/// MCP の 1 接続ぶん（= エージェントの 1 セッション）。開き直しは新しい接続で表す。
struct AgentSession {
    app: ShitateyaApp,
    next_id: std::cell::Cell<u32>,
}

impl AgentSession {
    fn connect() -> Self {
        Self {
            app: ShitateyaApp::new(),
            next_id: std::cell::Cell::new(1),
        }
    }

    fn request(&self, method: &str, params: Value) -> Value {
        let id = self.next_id.get();
        self.next_id.set(id + 1);
        let req = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        McpSession::new(&self.app)
            .handle_line(&req.to_string())
            .expect("MCP responds")
    }

    fn call(&self, name: &str, args: Value) -> Value {
        let resp = self.request("tools/call", json!({ "name": name, "arguments": args }));
        assert_eq!(
            resp["result"]["isError"], false,
            "tool {name} failed: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    }

    fn tool_description(&self, tool: &str) -> Value {
        let resp = self.request("tools/list", json!({}));
        resp["result"]["tools"]
            .as_array()
            .expect("tools array")
            .iter()
            .find(|t| t["name"] == tool)
            .cloned()
            .unwrap_or_else(|| panic!("tool {tool} is listed"))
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

/// 単色の映像に純音を載せた素材動画を作る。
fn make_clip(dir: &Path, name: &str, color: &str, tone_hz: u32) -> String {
    let path = dir.join(name);
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("color=c={color}:s=640x360:r=30:d=3"),
        "-f",
        "lavfi",
        "-i",
        &format!("sine=frequency={tone_hz}:duration=3:sample_rate=48000"),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        path.to_str().unwrap(),
    ]);
    path.to_string_lossy().to_string()
}

fn make_bgm(dir: &Path) -> String {
    let path = dir.join("bgm.wav");
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &format!("sine=frequency={TONE_BGM_HZ}:duration=6:sample_rate=48000"),
        path.to_str().unwrap(),
    ]);
    path.to_string_lossy().to_string()
}

/// 画像または動画の `time_sec` 地点の中央の画素（RGB）を読む。
fn center_pixel(media: &str, time_sec: Option<f64>) -> [u8; 3] {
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
            "crop=2:2:(iw-2)/2:(ih-2)/2,scale=1:1",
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

fn assert_color(actual: [u8; 3], expected: [u8; 3], what: &str) {
    let close = actual
        .iter()
        .zip(expected.iter())
        .all(|(a, e)| (i16::from(*a) - i16::from(*e)).abs() <= 40);
    assert!(close, "{what}: expected ~{expected:?}, got {actual:?}");
}

/// 書き出した動画の [start, start+dur) 秒に、`hz` の純音がどれだけ入っているか（dBFS の平均）。
fn tone_level_db(media: &str, start: f64, dur: f64, hz: u32) -> f64 {
    let band = format!("bandpass=f={hz}:width_type=q:w=30");
    let filter = format!("{band},{band},{band},volumedetect");
    let out = Command::new("ffmpeg")
        .args(["-hide_banner", "-nostats"])
        .args(["-ss", &format!("{start:.3}"), "-t", &format!("{dur:.3}")])
        .args(["-i", media, "-af", &filter, "-vn", "-f", "null", "-"])
        .output()
        .expect("ffmpeg runs");
    let log = String::from_utf8_lossy(&out.stderr);
    log.lines()
        .find_map(|line| {
            line.split("mean_volume:")
                .nth(1)
                .and_then(|rest| rest.trim().trim_end_matches(" dB").parse::<f64>().ok())
        })
        .unwrap_or(-120.0)
}

fn assert_audible(media: &str, start: f64, hz: u32, what: &str) {
    let level = tone_level_db(media, start, 2.0, hz);
    assert!(
        level > -35.0,
        "{what}: {hz}Hz should be audible, got {level:.1} dB"
    );
}

fn assert_silent(media: &str, start: f64, hz: u32, what: &str) {
    let level = tone_level_db(media, start, 2.0, hz);
    assert!(
        level < -55.0,
        "{what}: {hz}Hz should be silent, got {level:.1} dB"
    );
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

fn scratch_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "shitateya_agent_clip_audio_mute_{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("scratch dir");
    dir
}

#[test]
fn agent_mutes_only_the_sound_of_a_video_clip_and_keeps_its_picture() {
    if !ffmpeg_available() {
        eprintln!("SKIPPED (not verified): ffmpeg is not installed, so frames and exported audio cannot be inspected");
        return;
    }
    let dir = scratch_dir();
    let project = dir.join("memories.sht").to_string_lossy().to_string();
    let clip_a = make_clip(&dir, "a_red_440.mp4", "red", TONE_A_HZ);
    let clip_b = make_clip(&dir, "b_blue_1000.mp4", "blue", TONE_B_HZ);
    let bgm = make_bgm(&dir);
    let frame_path = |name: &str| dir.join(name).to_string_lossy().to_string();
    let export = |agent: &AgentSession, name: &str| {
        let out = frame_path(name);
        agent.call(
            "export_video",
            json!({ "project_path": project, "output_path": out, "mix_preset": "full_mix" }),
        );
        out
    };

    // 1〜2. 縦型プロジェクトに動画 A・B と BGM を置き、現場音を書き出しへ入れる
    let agent = AgentSession::connect();
    agent.call(
        "create_project",
        json!({ "project_path": project, "name": "思い出", "width": 1080, "height": 1920, "fps": 30 }),
    );
    for (id, path, start) in [("clip_a", &clip_a, 0), ("clip_b", &clip_b, 3000)] {
        agent.call(
            "add_timeline_clip",
            json!({
                "project_path": project, "track_id": "v1", "placement_mode": "exact",
                "id": id, "name": id, "source_path": path, "start_ms": start, "duration_ms": 3000
            }),
        );
        agent.call(
            "set_audio_split_edit",
            json!({ "project_path": project, "clip_id": id }),
        );
    }
    agent.call(
        "add_timeline_clip",
        json!({
            "project_path": project, "track_id": "a_bgm", "placement_mode": "exact",
            "id": "bgm", "name": "bgm", "source_path": bgm, "start_ms": 0, "duration_ms": 6000
        }),
    );
    agent.call(
        "set_clip_audio_mix",
        json!({ "project_path": project, "clip_id": "clip_b", "audio_gain_db": -6.0, "fade_in_ms": 500 }),
    );

    // 3. 消音前の基準
    let before = export(&agent, "before.mp4");
    assert_audible(&before, 0.5, TONE_A_HZ, "before mute, clip A sound");
    assert_audible(&before, 3.8, TONE_B_HZ, "before mute, clip B sound");
    assert_audible(&before, 0.5, TONE_BGM_HZ, "before mute, BGM");
    assert_color(
        center_pixel(&before, Some(1.0)),
        RED,
        "before mute, export @1s",
    );
    assert_color(
        center_pixel(&before, Some(4.0)),
        BLUE,
        "before mute, export @4s",
    );

    // 4. 道具の説明を確かめ、取り違えて動画 B を消音してしまう
    let mix_tool = agent.tool_description("set_clip_audio_mix");
    let description = mix_tool["description"]
        .as_str()
        .unwrap_or_default()
        .to_lowercase();
    assert!(
        mix_tool["inputSchema"]["properties"]["muted"].is_object()
            && description.contains("mute")
            && description.contains("picture"),
        "set_clip_audio_mix explains that muting keeps the picture: {mix_tool}"
    );
    let wrong = agent.call(
        "set_clip_audio_mix",
        json!({ "project_path": project, "clip_id": "clip_b", "muted": true }),
    );
    assert_eq!(clip_in(&wrong, "clip_b")["muted"], true);
    let wrong_export = export(&agent, "wrong.mp4");
    assert_silent(&wrong_export, 3.8, TONE_B_HZ, "wrongly muted clip B sound");
    assert_audible(
        &wrong_export,
        0.5,
        TONE_A_HZ,
        "clip A sound while B is wrongly muted",
    );
    assert_color(
        center_pixel(&wrong_export, Some(4.0)),
        BLUE,
        "wrongly muted export @4s",
    );

    // やり直し: 動画 B の消音を外し、動画 A を消音する。B の音量・フェードは保たれる
    let undone = agent.call(
        "set_clip_audio_mix",
        json!({ "project_path": project, "clip_id": "clip_b", "muted": false }),
    );
    let b = clip_in(&undone, "clip_b");
    assert_eq!(b["muted"], false);
    assert_eq!(b["audio_gain_db"], -6.0);
    assert_eq!(b["fade_in_ms"], 500);
    let muted = agent.call(
        "set_clip_audio_mix",
        json!({ "project_path": project, "clip_id": "clip_a", "muted": true }),
    );
    assert_eq!(clip_in(&muted, "clip_a")["muted"], true);

    // 音量だけ変えても（muted を省略しても）消音の状態は変わらない
    let gain_only = agent.call(
        "set_clip_audio_mix",
        json!({ "project_path": project, "clip_id": "clip_a", "audio_gain_db": -3.0 }),
    );
    let a = clip_in(&gain_only, "clip_a");
    assert_eq!(a["muted"], true);
    assert_eq!(a["audio_gain_db"], -3.0);

    // 消音の指定を文字列で渡してしまうと、成功に見せずに誤りとして返し、状態は変えない
    let typo = agent.request(
        "tools/call",
        json!({ "name": "set_clip_audio_mix", "arguments": {
            "project_path": project, "clip_id": "clip_a", "muted": "false"
        }}),
    );
    assert_eq!(
        typo["result"]["isError"], true,
        "string muted is rejected: {typo}"
    );
    let unchanged = agent.call("inspect_project", json!({ "project_path": project }));
    assert_eq!(clip_in(&unchanged, "clip_a")["muted"], true);

    // 5. 確認用静止画に動画 A が写る
    let still = frame_path("muted_1s.png");
    let frame = agent.call(
        "render_timeline_frame",
        json!({ "project_path": project, "time_ms": 1000, "output_path": still }),
    );
    assert!(
        frame["active_clip_ids"]
            .as_array()
            .expect("active clips")
            .iter()
            .any(|id| id == "clip_a"),
        "muted clip A is still drawn: {frame}"
    );
    assert_color(center_pixel(&still, None), RED, "muted still @1s");

    // 6. 書き出しは映像が残り、動画 A の音だけが消える
    let after = export(&agent, "after.mp4");
    assert_color(center_pixel(&after, Some(1.0)), RED, "muted export @1s");
    assert_color(center_pixel(&after, Some(4.0)), BLUE, "muted export @4s");
    assert_silent(&after, 0.5, TONE_A_HZ, "after mute, clip A sound");
    assert_audible(&after, 0.5, TONE_BGM_HZ, "after mute, BGM");
    assert_audible(&after, 3.8, TONE_B_HZ, "after mute, clip B sound");

    // 7. 開き直しても消音のまま、見え方も同じ
    let reopened = AgentSession::connect();
    let inspected = reopened.call("inspect_project", json!({ "project_path": project }));
    assert_eq!(clip_in(&inspected, "clip_a")["muted"], true);
    let reopened_still = frame_path("reopened_1s.png");
    reopened.call(
        "render_timeline_frame",
        json!({ "project_path": project, "time_ms": 1000, "output_path": reopened_still }),
    );
    assert_color(
        center_pixel(&reopened_still, None),
        RED,
        "reopened still @1s",
    );

    // 独立した配置の分離音も、動画 A の消音で鳴らない
    reopened.call(
        "set_audio_split_edit",
        json!({
            "project_path": project, "clip_id": "clip_a", "detached": true,
            "detached_start_ms": 3000, "detached_duration_ms": 3000
        }),
    );
    let detached = export(&reopened, "detached.mp4");
    assert_silent(
        &detached,
        3.8,
        TONE_A_HZ,
        "detached split audio of muted clip A",
    );
    assert_audible(
        &detached,
        3.8,
        TONE_B_HZ,
        "clip B sound next to detached audio",
    );
    assert_color(
        center_pixel(&detached, Some(1.0)),
        RED,
        "detached export @1s",
    );
}
