//! 利用者シナリオ: AI エージェントにプリセットの名前で演出を頼む（Issue #96）
//!
//! 正本は `docs/system/scenarios/agent-apply-preset.md`。AI エージェントが使う
//! MCP の入口（`McpSession` の `tools/call`）を通して、プリセット一覧確認・
//! 色（モノクロ）・動き（パルス→ケン・バーンズ差し替え＋1回 Undo/Redo）・
//! 切り抜き（シネスコ黒帯＋非矩形マスクの skipped）・つなぎ（白フラッシュ）・
//! 独自保存プリセット・エラー時の無変更・別アプリ再起動での永続化までを、
//! 実プレビュー PNG と実 FFmpeg MP4 の画素で検証する。

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

const W: u32 = 1080;
const H: u32 = 1920;

const ORANGE_SAMPLE: (u32, u32) = (W / 2, 200);
const BELOW_SQUARE: (u32, u32) = (W / 2, H / 2 + 290);
const TOP_BAND: (u32, u32) = (W / 2, 20);
const CENTER: (u32, u32) = (W / 2, H / 2);
const FLASH_PEAK_SEC: f64 = 3_140.0 / 1_000.0;

struct SessionClient<'a> {
    session: McpSession<'a>,
}

impl<'a> SessionClient<'a> {
    fn new(app: &'a ShitateyaApp) -> Self {
        Self {
            session: McpSession::new(app),
        }
    }

    fn send(&self, name: &str, args: Value) -> Value {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        self.session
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

/// 写真 A: 1280×720 オレンジ一色、中央に白い 200×200 正方形。
fn make_photo_a(dir: &Path) -> String {
    let path = dir.join("photo_a_orange_square.png");
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "color=c=0xFFA500:s=1280x720:r=30:d=1",
        "-vf",
        "drawbox=x=(iw-200)/2:y=(ih-200)/2:w=200:h=200:color=0xFFFFFF:t=fill",
        "-frames:v",
        "1",
        path.to_str().unwrap(),
    ]);
    path.to_string_lossy().to_string()
}

/// 動画 B: 1280×720 緑一色、上端から 8%（58px）の帯だけ赤。3 秒 30fps。
fn make_video_b(dir: &Path) -> String {
    let path = dir.join("video_b_green_redband.mp4");
    run_ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "color=c=0x00FF00:s=1280x720:r=30:d=3",
        "-vf",
        "drawbox=x=0:y=0:w=iw:h=58:color=0xFF0000:t=fill",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "12",
        path.to_str().unwrap(),
    ]);
    path.to_string_lossy().to_string()
}

/// 画像または動画の `time_sec` 地点の `(x, y)` 付近（4×4 平均）の RGB を読む。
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
        "pixel read failed for {media}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    [out.stdout[0], out.stdout[1], out.stdout[2]]
}

fn is_gray([r, g, b]: [u8; 3]) -> bool {
    let rg = (i16::from(r) - i16::from(g)).abs();
    let gb = (i16::from(g) - i16::from(b)).abs();
    let rb = (i16::from(r) - i16::from(b)).abs();
    rg <= 12 && gb <= 12 && rb <= 12
}

fn is_white_or_bright([r, g, b]: [u8; 3]) -> bool {
    r >= 200 && g >= 200 && b >= 200
}

fn is_red([r, g, b]: [u8; 3]) -> bool {
    r >= 200 && g <= 80 && b <= 80
}

fn is_green([r, g, b]: [u8; 3]) -> bool {
    r <= 80 && g >= 200 && b <= 80
}

fn is_orange([r, g, b]: [u8; 3]) -> bool {
    r >= 200 && (110..=210).contains(&g) && b <= 60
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
        "shitateya_agent_apply_preset_{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("scratch dir");
    dir
}

#[test]
fn agent_applies_presets_to_clips_with_visual_verification_replacement_undo_and_reload() {
    if !ffmpeg_available() {
        eprintln!("SKIPPED (not verified): ffmpeg is not installed, so frames cannot be inspected");
        return;
    }

    let dir = scratch_dir();
    let preset_dir = dir.join("presets");
    let project = dir.join("memories.sht").to_string_lossy().to_string();
    let photo_a = make_photo_a(&dir);
    let video_b = make_video_b(&dir);
    let out = |name: &str| dir.join(name).to_string_lossy().to_string();

    let app = ShitateyaApp::with_preset_dir(&preset_dir);
    let agent = SessionClient::new(&app);

    let still = |client: &SessionClient<'_>, ms: u32, name: &str| {
        let path = out(name);
        client.call(
            "render_timeline_frame",
            json!({ "project_path": project, "time_ms": ms, "output_path": path }),
        );
        path
    };
    let export = |client: &SessionClient<'_>, name: &str| {
        let path = out(name);
        client.call(
            "export_video",
            json!({ "project_path": project, "output_path": path }),
        );
        path
    };

    // 1. プリセット一覧に対象の 4 種が揃っていることを確かめる
    let listed = agent.call("list_presets", json!({}));
    let preset_ids: Vec<&str> = listed["presets"]
        .as_array()
        .expect("presets array")
        .iter()
        .filter_map(|p| p["id"].as_str())
        .collect();
    for expected in [
        "builtin_look_monochrome_high_contrast",
        "builtin_anim_ken_burns_in",
        "builtin_mask_cinemascope_235",
        "builtin_transition_white_flash",
    ] {
        assert!(
            preset_ids.contains(&expected),
            "preset '{expected}' missing from list_presets"
        );
    }

    // 前提のプロジェクト（1080×1920, 30fps）とクリップ A（0〜3s）・クリップ B（3〜6s）
    agent.call(
        "create_project",
        json!({
            "project_path": project,
            "name": "縦型の思い出ムービー",
            "width": W,
            "height": H,
            "fps": 30
        }),
    );
    agent.call(
        "add_timeline_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "placement_mode": "exact",
            "id": "photo_a",
            "name": "写真 A",
            "source_path": photo_a,
            "start_ms": 0,
            "duration_ms": 3000
        }),
    );
    agent.call(
        "add_timeline_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "placement_mode": "exact",
            "id": "video_b",
            "name": "動画 B",
            "source_path": video_b,
            "start_ms": 3000,
            "duration_ms": 3000
        }),
    );

    // 手で付けたキーフレームと効果を用意（プリセットの当て直しでも消えないことを後で確認）
    agent.call(
        "upsert_clip_keyframe",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "id": "manual_opacity_keep",
            "property": "opacity",
            "time_ms": 0,
            "value": 1.0,
            "easing": "linear"
        }),
    );
    agent.call(
        "add_clip_effect",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "id": "manual_blur_keep",
            "kind": "gaussian_blur",
            "enabled": false,
            "intensity": 0.0
        }),
    );

    // 2. 当てる前の基準: 1s のオレンジ部分はオレンジ、4s の上端 20px は赤・中央は緑
    let base_1s = still(&agent, 1000, "base_1s.png");
    let px_base_orange = pixel(&base_1s, None, ORANGE_SAMPLE);
    assert!(
        is_orange(px_base_orange),
        "baseline 1s orange area should be orange, got {px_base_orange:?}"
    );
    let base_4s = still(&agent, 4000, "base_4s.png");
    let px_base_top = pixel(&base_4s, None, TOP_BAND);
    let px_base_center = pixel(&base_4s, None, CENTER);
    assert!(
        is_red(px_base_top),
        "baseline 4s top band should be red, got {px_base_top:?}"
    );
    assert!(
        is_green(px_base_center),
        "baseline 4s center should be green, got {px_base_center:?}"
    );

    // 3. 写真 A にモノクロ高コントラストを当てる
    let mono_resp = agent.call(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "preset_id": "builtin_look_monochrome_high_contrast"
        }),
    );
    assert!(
        mono_resp["applied"]
            .as_array()
            .expect("applied array")
            .iter()
            .any(|item| item["kind"] == "color_grade"),
        "applied must include color_grade: {mono_resp}"
    );
    assert!(
        mono_resp["skipped"]
            .as_array()
            .expect("skipped array")
            .iter()
            .any(|item| item["kind"] == "effect"
                && item["target"] == "film_grain"
                && !item["reason"].as_str().unwrap_or_default().is_empty()),
        "skipped must include film_grain with reason: {mono_resp}"
    );
    let mono_still_1s = still(&agent, 1000, "mono_1s.png");
    let px_mono_still = pixel(&mono_still_1s, None, ORANGE_SAMPLE);
    assert!(
        is_gray(px_mono_still) && !is_white_or_bright(px_mono_still),
        "monochrome still @1s should turn orange into gray, got {px_mono_still:?}"
    );

    // 迷い・差し替え・1回 Undo / Redo:
    // まず誤って「パルス」（builtin_anim_pulse）を当ててから、ケン・バーンズへ当て直す
    let pulse_resp = agent.call(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "preset_id": "builtin_anim_pulse"
        }),
    );
    let pulse_kfs = clip_in(&pulse_resp, "photo_a")["keyframes"]
        .as_array()
        .cloned()
        .expect("keyframes");
    assert!(
        pulse_kfs
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.09).abs() < 1e-4),
        "pulse should add 1.09 zoom peak: {pulse_kfs:?}"
    );

    // 4. ケン・バーンズを当て直す（同じ動きカテゴリなのでパルスは入れ替わり、モノクロと手動設定は残る）
    let kb_resp = agent.call(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "preset_id": "builtin_anim_ken_burns_in"
        }),
    );
    let kb_clip = clip_in(&kb_resp, "photo_a");
    let kb_kfs = kb_clip["keyframes"].as_array().expect("keyframes");
    assert!(
        kb_kfs
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.18).abs() < 1e-4),
        "ken burns should set 1.18 zoom: {kb_kfs:?}"
    );
    assert!(
        !kb_kfs
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.09).abs() < 1e-4),
        "pulse 1.09 zoom point must be replaced: {kb_kfs:?}"
    );
    assert!(
        (kb_clip["adjustment"]["saturation"].as_f64().unwrap() + 1.0).abs() < 1e-4,
        "monochrome color grade must remain after animation replacement"
    );
    assert!(
        kb_kfs.iter().any(|kf| kf["id"] == "manual_opacity_keep"),
        "manual keyframe must remain after preset replacement"
    );
    assert!(
        kb_clip["effects"]
            .as_array()
            .expect("effects")
            .iter()
            .any(|fx| fx["id"] == "manual_blur_keep"),
        "manual effect must remain after preset replacement"
    );

    // 1回の undo_project でケン・バーンズ適用前の状態（パルス）へまとめて戻る
    let undone = agent.call("undo_project", json!({ "project_path": project }));
    let undone_kfs = clip_in(&undone, "photo_a")["keyframes"]
        .as_array()
        .cloned()
        .expect("keyframes after undo");
    assert!(
        undone_kfs
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.09).abs() < 1e-4),
        "single undo must restore pulse 1.09 zoom: {undone_kfs:?}"
    );
    assert!(
        !undone_kfs
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.18).abs() < 1e-4),
        "single undo must remove ken burns 1.18 zoom: {undone_kfs:?}"
    );
    assert!(
        (clip_in(&undone, "photo_a")["adjustment"]["saturation"]
            .as_f64()
            .unwrap()
            + 1.0)
            .abs()
            < 1e-4,
        "monochrome must remain after undoing ken burns"
    );

    // 1回の redo_project でケン・バーンズに戻る
    let redone = agent.call("redo_project", json!({ "project_path": project }));
    let redone_kfs = clip_in(&redone, "photo_a")["keyframes"]
        .as_array()
        .cloned()
        .expect("keyframes after redo");
    assert!(
        redone_kfs
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.18).abs() < 1e-4),
        "redo must restore ken burns 1.18 zoom: {redone_kfs:?}"
    );
    assert!(
        !redone_kfs
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.09).abs() < 1e-4),
        "redo must not bring back pulse 1.09 zoom: {redone_kfs:?}"
    );

    // ケン・バーンズの実静止画確認: 0s では中央+290px が灰色（正方形外）、2.9s では白（正方形内）
    let kb_still_0 = still(&agent, 0, "kb_0s.png");
    let kb_still_29 = still(&agent, 2900, "kb_2900ms.png");
    let px_kb_0_still = pixel(&kb_still_0, None, BELOW_SQUARE);
    let px_kb_29_still = pixel(&kb_still_29, None, BELOW_SQUARE);
    assert!(
        is_gray(px_kb_0_still) && !is_white_or_bright(px_kb_0_still),
        "ken burns still @0s below square should be gray (outside square), got {px_kb_0_still:?}"
    );
    assert!(
        is_white_or_bright(px_kb_29_still),
        "ken burns still @2.9s below square should be white (inside zoomed square), got {px_kb_29_still:?}"
    );

    // 非矩形マスク（円形ポートレート）は代替せず skipped に理由付きで返ることを確認し、Undo で戻す
    let circle_resp = agent.call(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "video_b",
            "preset_id": "builtin_mask_circle_portrait"
        }),
    );
    assert!(
        circle_resp["skipped"]
            .as_array()
            .expect("skipped array")
            .iter()
            .any(|item| item["kind"] == "crop_mask"
                && item["target"] == "circle"
                && !item["reason"].as_str().unwrap_or_default().is_empty()),
        "circle mask must be reported in skipped with reason: {circle_resp}"
    );
    agent.call("undo_project", json!({ "project_path": project }));

    // 5. 動画 B にシネマスコープの黒帯を当てる
    let cinema_resp = agent.call(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "video_b",
            "preset_id": "builtin_mask_cinemascope_235"
        }),
    );
    assert!(
        cinema_resp["applied"]
            .as_array()
            .expect("applied array")
            .iter()
            .any(|item| item["kind"] == "crop"),
        "cinemascope applied must include crop: {cinema_resp}"
    );
    let cinema_still_4s = still(&agent, 4000, "cinema_4s.png");
    let px_cinema_top = pixel(&cinema_still_4s, None, TOP_BAND);
    let px_cinema_center = pixel(&cinema_still_4s, None, CENTER);
    assert!(
        !is_red(px_cinema_top),
        "cinemascope still @4s top band should no longer be red, got {px_cinema_top:?}"
    );
    assert!(
        is_green(px_cinema_center),
        "cinemascope still @4s center should stay green, got {px_cinema_center:?}"
    );

    // 白フラッシュを当てる前の動画書き出し（モノクロ・ケンバーンズ・シネスコ・3.14s 緑の基準を確認）
    let before_flash_mp4 = export(&agent, "before_flash.mp4");
    let px_mono_mp4 = pixel(&before_flash_mp4, Some(1.0), ORANGE_SAMPLE);
    assert!(
        is_gray(px_mono_mp4) && !is_white_or_bright(px_mono_mp4),
        "monochrome export @1s should be gray, got {px_mono_mp4:?}"
    );
    let px_kb_0_mp4 = pixel(&before_flash_mp4, Some(0.05), BELOW_SQUARE);
    let px_kb_29_mp4 = pixel(&before_flash_mp4, Some(2.9), BELOW_SQUARE);
    assert!(
        is_gray(px_kb_0_mp4) && !is_white_or_bright(px_kb_0_mp4),
        "ken burns export @0.05s below square should be gray, got {px_kb_0_mp4:?}"
    );
    assert!(
        is_white_or_bright(px_kb_29_mp4),
        "ken burns export @2.9s below square should be white, got {px_kb_29_mp4:?}"
    );
    let px_cinema_top_mp4 = pixel(&before_flash_mp4, Some(4.0), TOP_BAND);
    let px_cinema_center_mp4 = pixel(&before_flash_mp4, Some(4.0), CENTER);
    assert!(
        !is_red(px_cinema_top_mp4),
        "cinemascope export @4s top band should not be red, got {px_cinema_top_mp4:?}"
    );
    assert!(
        is_green(px_cinema_center_mp4),
        "cinemascope export @4s center should stay green, got {px_cinema_center_mp4:?}"
    );
    let px_pre_flash_314 = pixel(&before_flash_mp4, Some(FLASH_PEAK_SEC), CENTER);
    assert!(
        is_green(px_pre_flash_314),
        "before white_flash, export @3.14s center should be green, got {px_pre_flash_314:?}"
    );

    // 6. 動画 B に白フラッシュを当てる（表示名指定でも解決できることも兼ねて確認）
    let flash_resp = agent.call(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "video_b",
            "preset_id": "白フラッシュ"
        }),
    );
    assert_eq!(flash_resp["preset_id"], "builtin_transition_white_flash");
    assert!(
        flash_resp["applied"]
            .as_array()
            .expect("applied array")
            .iter()
            .any(|item| item["kind"] == "transition"
                && item["target"] == "white_flash"
                && item["detail"]["duration_ms"] == 320),
        "white flash applied must include 320ms white_flash transition: {flash_resp}"
    );
    assert!(
        flash_resp["skipped"]
            .as_array()
            .expect("skipped array")
            .is_empty(),
        "transition internal curves must not be reported as skipped: {flash_resp}"
    );
    assert!(
        clip_in(&flash_resp, "video_b")["keyframes"]
            .as_array()
            .expect("video_b keyframes")
            .is_empty(),
        "transition preset must not stack internal curves onto clip keyframes"
    );

    // 書き出した動画の 3.14s（つなぎの山）が明るいことを実画素で確認
    let after_flash_mp4 = export(&agent, "after_flash.mp4");
    let px_flash_314 = pixel(&after_flash_mp4, Some(FLASH_PEAK_SEC), CENTER);
    assert!(
        is_white_or_bright(px_flash_314),
        "after white_flash, export @3.14s center should be bright (>=200), got {px_flash_314:?}"
    );

    // 7. 独自のプリセット（save_custom_macro で作った彩度を落とす色の調整だけ）を動画 B へ当てる
    agent.call(
        "save_custom_macro",
        json!({
            "id": "custom_desaturate_only",
            "name": "彩度を落とす",
            "description": "動画の彩度を完全に抜く独自プリセット",
            "color_grade": {
                "saturation": -1.0
            }
        }),
    );
    let custom_resp = agent.call(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "video_b",
            "preset_id": "custom_desaturate_only"
        }),
    );
    assert!(
        custom_resp["applied"]
            .as_array()
            .expect("applied array")
            .iter()
            .any(|item| item["kind"] == "color_grade"),
        "custom preset applied must include color_grade: {custom_resp}"
    );
    let custom_still_45 = still(&agent, 4500, "custom_desat_4500ms.png");
    let px_custom_center = pixel(&custom_still_45, None, CENTER);
    let px_custom_top = pixel(&custom_still_45, None, TOP_BAND);
    assert!(
        is_gray(px_custom_center),
        "custom desaturate still @4.5s center should be gray, got {px_custom_center:?}"
    );
    assert!(
        !is_red(px_custom_top),
        "cinemascope crop must stay active after custom color preset, got {px_custom_top:?}"
    );

    // 失敗ケース: 存在しない ID・字幕プリセット・音バランスプリセットはエラーになり保存ファイルを変えない
    let saved_before = std::fs::read_to_string(&project).expect("read .sht before errors");
    let missing_err = agent.call_err(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "preset_id": "missing_preset_999"
        }),
    );
    assert!(
        missing_err.contains("missing_preset_999"),
        "missing preset error should name the ID: {missing_err}"
    );
    let subtitle_err = agent.call_err(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "preset_id": "builtin_subtitle_standard_bottom"
        }),
    );
    assert!(
        subtitle_err.contains("subtitle_style") || subtitle_err.contains("cannot be applied"),
        "subtitle preset error should explain unsupported category: {subtitle_err}"
    );
    let audio_err = agent.call_err(
        "apply_preset_to_clip",
        json!({
            "project_path": project,
            "track_id": "v1",
            "clip_id": "photo_a",
            "preset_id": "builtin_audio_voice_ducking"
        }),
    );
    assert!(
        audio_err.contains("audio_mix") || audio_err.contains("cannot be applied"),
        "audio mix preset error should explain unsupported category: {audio_err}"
    );
    assert_eq!(
        std::fs::read_to_string(&project).expect("read .sht after errors"),
        saved_before,
        "failed apply_preset_to_clip calls must not modify .sht file"
    );

    // 維持すべき状態: アプリを作り直して開き直しても当てた内容がそのまま残り同じ見え方になる
    let reopened_app = ShitateyaApp::with_preset_dir(&preset_dir);
    let reopened = SessionClient::new(&reopened_app);
    let inspected = reopened.call("inspect_project", json!({ "project_path": project }));
    let reloaded_a = clip_in(&inspected, "photo_a");
    let reloaded_b = clip_in(&inspected, "video_b");
    assert!(
        (reloaded_a["adjustment"]["saturation"].as_f64().unwrap() + 1.0).abs() < 1e-4,
        "reopened photo_a must retain monochrome saturation"
    );
    assert!(
        reloaded_a["keyframes"]
            .as_array()
            .expect("reloaded photo_a keyframes")
            .iter()
            .any(|kf| kf["property"] == "zoom"
                && (kf["value"].as_f64().unwrap() - 1.18).abs() < 1e-4),
        "reopened photo_a must retain ken burns zoom"
    );
    assert!(
        reloaded_a["keyframes"]
            .as_array()
            .expect("reloaded photo_a keyframes")
            .iter()
            .any(|kf| kf["id"] == "manual_opacity_keep"),
        "reopened photo_a must retain manual keyframe"
    );
    assert!(
        (reloaded_b["transform"]["crop_y"].as_f64().unwrap() - 0.12).abs() < 1e-4,
        "reopened video_b must retain cinemascope crop_y"
    );
    assert!(
        inspected["timeline"]["styled_transitions"]
            .as_array()
            .expect("styled_transitions")
            .iter()
            .any(|tr| tr["clip_id"] == "video_b"
                && tr["style"] == "white_flash"
                && tr["duration_ms"] == 320),
        "reopened timeline must retain white_flash styled transition"
    );

    let reloaded_1s = still(&reopened, 1000, "reloaded_1s.png");
    let reloaded_29s = still(&reopened, 2900, "reloaded_2900ms.png");
    let reloaded_45s = still(&reopened, 4500, "reloaded_4500ms.png");
    assert!(
        is_gray(pixel(&reloaded_1s, None, ORANGE_SAMPLE)),
        "reloaded @1s must still be gray"
    );
    assert!(
        is_white_or_bright(pixel(&reloaded_29s, None, BELOW_SQUARE)),
        "reloaded @2.9s below square must still be white"
    );
    assert!(
        !is_red(pixel(&reloaded_45s, None, TOP_BAND)),
        "reloaded @4.5s top band must still not be red"
    );
    assert!(
        is_gray(pixel(&reloaded_45s, None, CENTER)),
        "reloaded @4.5s center must still be gray"
    );
}
