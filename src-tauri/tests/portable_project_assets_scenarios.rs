//! 利用者シナリオ: 素材ごと持ち運べるプロジェクト（Issue #59）
//!
//! 正本: `docs/system/scenarios/portable-project-assets.md`
//! 入口は利用者・AI エージェントと同じ MCP の道具（`shitateya cli apply` も同じ道具を呼ぶ）。
//! 「移した先で開き直す」は、毎回新しい `ShitateyaApp`（= アプリの起動し直し）で確かめる。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct Workspace {
    root: PathBuf,
}

impl Workspace {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_portable_{label}_{}_{seq}",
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
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    RgbaImage::from_pixel(64, 36, Rgba(rgba))
        .save_with_format(path, ImageFormat::Png)
        .expect("write png fixture");
}

/// 16-bit mono PCM WAV（中立な正弦波）。`seconds` で長さ（＝ファイルの大きさ）を変えられる。
fn write_wav(path: &Path, freq: f64, seconds: f64) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let rate = 8_000u32;
    let samples = (f64::from(rate) * seconds) as u32;
    let data_len = samples * 2;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for i in 0..samples {
        let t = f64::from(i) / f64::from(rate);
        let v = ((t * freq * std::f64::consts::TAU).sin() * 8_000.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    fs::write(path, out).expect("write wav fixture");
}

fn center_pixel(png: &Path) -> [u8; 4] {
    let img = image::open(png).expect("decode png").to_rgba8();
    img.get_pixel(img.width() / 2, img.height() / 2).0
}

fn assert_color(label: &str, px: [u8; 4], expect: [u8; 3]) {
    let close = px[..3]
        .iter()
        .zip(expect.iter())
        .all(|(a, b)| (i32::from(*a) - i32::from(*b)).abs() <= 24);
    assert!(close, "{label}: expected about {expect:?}, got {px:?}");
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

    fn raw(&self, name: &str, args: Value) -> Value {
        let id = self.seq.fetch_add(1, Ordering::Relaxed);
        let req = json!({
            "jsonrpc": "2.0", "id": id, "method": "tools/call",
            "params": { "name": name, "arguments": args }
        });
        self.session
            .handle_line(&req.to_string())
            .expect("MCP tool responds")
    }

    fn call(&self, name: &str, args: Value) -> Value {
        let resp = self.raw(name, args);
        assert_eq!(
            resp["result"]["isError"], false,
            "tool {name} failed: {resp}"
        );
        resp["result"]["structuredContent"].clone()
    }

    fn call_err(&self, name: &str, args: Value) -> String {
        let resp = self.raw(name, args);
        assert_eq!(
            resp["result"]["isError"], true,
            "tool {name} should fail: {resp}"
        );
        resp.to_string()
    }
}

/// `.sht` から素材の参照先と更新の記録を取り除いた「作品の中身」。
fn work_content(sht: &Path) -> Value {
    let mut doc: Value = serde_json::from_str(&fs::read_to_string(sht).unwrap()).unwrap();
    fn strip(v: &mut Value) {
        match v {
            Value::Object(map) => {
                for key in ["source_path", "path", "audio_source_path"] {
                    if let Some(slot) = map.get_mut(key) {
                        if slot.is_string() {
                            *slot = json!("<asset>");
                        }
                    }
                }
                for key in ["revision", "updated_at"] {
                    map.remove(key);
                }
                for child in map.values_mut() {
                    strip(child);
                }
            }
            Value::Array(items) => items.iter_mut().for_each(strip),
            _ => {}
        }
    }
    strip(&mut doc);
    doc
}

fn missing_paths(listed: &Value) -> Vec<String> {
    let mut paths: Vec<String> = listed["missing"]
        .as_array()
        .expect("missing array")
        .iter()
        .map(|m| m["path"].as_str().unwrap().to_string())
        .collect();
    paths.sort();
    paths
}

fn users_of<'v>(listed: &'v Value, path_suffix: &str) -> &'v Vec<Value> {
    listed["missing"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["path"].as_str().unwrap().ends_with(path_suffix))
        .unwrap_or_else(|| panic!("{path_suffix} should be listed as missing: {listed}"))["used_by"]
        .as_array()
        .unwrap()
}

/// 取り込み用 PSD を、Shitateya 自身の PSD 書き出しで作る（中立な単色レイヤー 1 枚）。
fn make_psd(ws: &Workspace, png: &Path, psd: &Path) {
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = Mcp::new(&app);
    let helper = ws.path("psd-helper/helper.sht");
    mcp.call(
        "create_project",
        json!({ "project_path": s(&helper), "name": "helper", "width": 64, "height": 36 }),
    );
    mcp.call(
        "add_layer",
        json!({ "project_path": s(&helper), "name": "Green", "kind": "image", "source_path": s(png) }),
    );
    fs::create_dir_all(psd.parent().unwrap()).unwrap();
    mcp.call(
        "export_psd",
        json!({ "project_path": s(&helper), "output_path": s(psd) }),
    );
    assert!(psd.is_file(), "PSD fixture should be written");
}

#[test]
fn scenario1_collect_assets_then_move_the_whole_folder_and_finish_elsewhere() {
    let ws = Workspace::new("collect");
    let red = ws.path("stills/photo.png");
    let blue = ws.path("other/photo.png");
    let tone = ws.path("music/tone.wav");
    let voice = ws.path("voice/voice.wav");
    let green_src = ws.path("psd-src/green.png");
    let psd = ws.path("取り込み一時/design.psd");
    write_png(&red, [255, 0, 0, 255]);
    write_png(&blue, [0, 0, 255, 255]);
    write_png(&green_src, [0, 255, 0, 255]);
    write_wav(&tone, 440.0, 2.0);
    write_wav(&voice, 660.0, 1.0);
    make_psd(&ws, &green_src, &psd);

    let project_dir = ws.path("作業 フォルダ");
    let sht = project_dir.join("sakuhin.sht");
    let p = s(&sht);

    // 1. 別々のフォルダの素材を使うプロジェクトを作る
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let mcp = Mcp::new(&app);
        mcp.call(
            "create_project",
            json!({ "project_path": p, "name": "sakuhin", "width": 64, "height": 36, "fps": 10 }),
        );
        mcp.call(
            "add_media_assets",
            json!({ "project_path": p, "paths": [s(&red), s(&blue), s(&tone), s(&psd)] }),
        );
        mcp.call(
            "add_layer",
            json!({ "project_path": p, "name": "Red", "kind": "image", "source_path": s(&red) }),
        );
        mcp.call(
            "import_psd",
            json!({ "project_path": p, "psd_path": s(&psd) }),
        );
        let inspected = mcp.call("inspect_project", json!({ "project_path": p }));
        let psd_layer_id = inspected["project"]["layers"][1]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let psd_layer_src = inspected["project"]["layers"][1]["source_path"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(
            psd_layer_src.starts_with(&s(&ws.path("取り込み一時"))),
            "PSD layer image is extracted next to the PSD (temp import folder): {psd_layer_src}"
        );
        mcp.call(
            "update_layer",
            json!({ "project_path": p, "layer_id": psd_layer_id, "opacity": 0.5 }),
        );
        for (id, src, start) in [("c_red", &red, 0), ("c_blue", &blue, 1000)] {
            mcp.call(
                "add_timeline_clip",
                json!({ "project_path": p, "track_id": "v1", "id": id, "name": id,
                        "source_path": s(src), "start_ms": start, "duration_ms": 1000,
                        "placement_mode": "exact" }),
            );
        }
        mcp.call(
            "add_timeline_clip",
            json!({ "project_path": p, "track_id": "a_bgm", "id": "bgm", "name": "tone",
                    "source_path": s(&tone), "start_ms": 0, "duration_ms": 2000,
                    "placement_mode": "exact" }),
        );
        mcp.call(
            "set_audio_split_edit",
            json!({ "project_path": p, "clip_id": "c_red", "audio_source_path": s(&voice) }),
        );
        mcp.call(
            "export_image",
            json!({ "project_path": p, "output_path": s(&ws.path("before.png")) }),
        );
    }
    let before_photo = image::open(ws.path("before.png")).unwrap().to_rgba8();
    let before_content = work_content(&sht);

    // 失敗: まとめ先に書き込めない → エラー、参照先は一切書き換わらない
    let assets_dir = project_dir.join("sakuhin_assets");
    fs::create_dir_all(&assets_dir).unwrap();
    set_readonly(&assets_dir, true);
    let sht_before_failure = fs::read_to_string(&sht).unwrap();
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let mcp = Mcp::new(&app);
        mcp.call_err("collect_project_assets", json!({ "project_path": p }));
    }
    set_readonly(&assets_dir, false);
    assert_eq!(fs::read_to_string(&sht).unwrap(), sht_before_failure);
    assert_eq!(
        fs::read_dir(&assets_dir).unwrap().count(),
        0,
        "no half-written files remain"
    );

    // 同じ名前で中身が違うファイルがまとめ先に既にあっても、上書きも再利用もしない
    fs::write(assets_dir.join("photo.png"), b"not the same photo").unwrap();

    // 2〜4. まとめる
    let collected = {
        let app = ShitateyaApp::with_in_memory_presets();
        let mcp = Mcp::new(&app);
        mcp.call("collect_project_assets", json!({ "project_path": p }))
    };
    assert_eq!(
        Path::new(collected["assets_dir"].as_str().unwrap())
            .file_name()
            .unwrap(),
        "sakuhin_assets"
    );
    let copied = collected["copied"].as_array().expect("copied array");
    // red, blue, tone, voice, psd, PSD のレイヤー画像（同じ写真をレイヤーとクリップで使っても 1 回）
    assert_eq!(
        copied.len(),
        6,
        "every distinct asset is copied exactly once: {collected}"
    );
    for entry in copied {
        let from = entry["from"].as_str().unwrap();
        let to = entry["to"].as_str().unwrap();
        assert!(
            Path::new(to).starts_with(&assets_dir),
            "{to} is inside the assets folder"
        );
        assert_eq!(
            fs::read(from).unwrap(),
            fs::read(to).unwrap(),
            "{to} equals {from}"
        );
    }
    assert_eq!(
        fs::read(assets_dir.join("photo.png")).unwrap(),
        b"not the same photo",
        "a different file with the same name is left untouched"
    );
    assert!(
        red.is_file() && blue.is_file() && tone.is_file(),
        "originals are kept"
    );
    assert_eq!(collected["missing"].as_array().unwrap().len(), 0);

    let saved = fs::read_to_string(&sht).unwrap();
    assert!(
        !saved.contains(&s(&ws.root)),
        "the saved project no longer records where the original assets were:\n{saved}"
    );
    assert_eq!(
        work_content(&sht),
        before_content,
        "only asset references changed"
    );

    // 2 回目: 増えない
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let mcp = Mcp::new(&app);
        let again = mcp.call("collect_project_assets", json!({ "project_path": p }));
        assert_eq!(again["copied"].as_array().unwrap().len(), 0, "{again}");
    }
    assert_eq!(fs::read_dir(&assets_dir).unwrap().count(), 7);

    // 5. フォルダごと移し、元の素材と一時フォルダを片付ける
    let moved_dir = ws.path("持ち出し先/作業 フォルダ");
    fs::create_dir_all(moved_dir.parent().unwrap()).unwrap();
    fs::rename(&project_dir, &moved_dir).unwrap();
    for dir in [
        "stills",
        "other",
        "music",
        "voice",
        "取り込み一時",
        "psd-src",
        "psd-helper",
    ] {
        fs::remove_dir_all(ws.path(dir)).unwrap();
    }
    let moved_sht = s(&moved_dir.join("sakuhin.sht"));

    // 6〜7. 起動し直して、移した先で開いて仕上げる
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = Mcp::new(&app);
    let inspected = mcp.call("inspect_project", json!({ "project_path": moved_sht }));
    assert_eq!(
        inspected["missing_assets"].as_array().unwrap().len(),
        0,
        "{inspected}"
    );
    for layer in inspected["project"]["layers"].as_array().unwrap() {
        let src = layer["source_path"].as_str().unwrap();
        assert!(
            Path::new(src).starts_with(&moved_dir) && Path::new(src).is_file(),
            "{src}"
        );
    }
    for asset in inspected["project"]["media_pool"].as_array().unwrap() {
        let src = asset["path"].as_str().unwrap();
        assert!(
            Path::new(src).starts_with(&moved_dir) && Path::new(src).is_file(),
            "{src}"
        );
    }
    let listed = mcp.call("list_missing_assets", json!({ "project_path": moved_sht }));
    assert_eq!(listed["missing_count"], 0, "{listed}");

    let after_png = ws.path("after.png");
    mcp.call(
        "export_image",
        json!({ "project_path": moved_sht, "output_path": s(&after_png) }),
    );
    let after_photo = image::open(&after_png).unwrap().to_rgba8();
    assert_eq!(
        after_photo, before_photo,
        "the photo export is unchanged after the move"
    );
    let mixed = center_pixel(&after_png);
    assert!(
        mixed[0] > 60 && mixed[1] > 60,
        "both the red photo and the PSD layer are drawn: {mixed:?}"
    );

    for (ms, expect) in [(500, [255, 0, 0]), (1500, [0, 0, 255])] {
        let frame = ws.path(&format!("frame_{ms}.png"));
        mcp.call(
            "render_timeline_frame",
            json!({ "project_path": moved_sht, "time_ms": ms, "output_path": s(&frame) }),
        );
        assert_color(&format!("frame at {ms}ms"), center_pixel(&frame), expect);
    }

    let video = ws.path("出力/after.mp4");
    let exported = mcp.call(
        "export_video",
        json!({ "project_path": moved_sht, "output_path": s(&video) }),
    );
    assert_eq!(exported["executed_ffmpeg"], true, "{exported}");
    assert_eq!(exported["duration_ms"], 2000);
    assert!(fs::metadata(&video).map(|m| m.len() > 0).unwrap_or(false));

    // 8. 素材プールの素材をそのまま使える
    let red_asset_id = inspected["project"]["media_pool"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["kind"] == "image")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let appended = mcp.call(
        "append_media_clips",
        json!({ "project_path": moved_sht, "track_id": "v2", "asset_ids": [red_asset_id],
                "default_image_duration_ms": 500 }),
    );
    let v2 = appended["timeline"]["tracks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "v2")
        .unwrap();
    let v2_src = v2["clips"][0]["source_path"].as_str().unwrap();
    assert!(Path::new(v2_src).starts_with(&moved_dir) && Path::new(v2_src).is_file());

    // 9. まとめた素材を 1 つ消すと、使っている所ごと一覧に現れる
    let blue_copy = copied
        .iter()
        .find(|e| e["from"].as_str().unwrap() == s(&blue))
        .unwrap()["to"]
        .as_str()
        .unwrap()
        .to_string();
    let blue_copy_name = Path::new(&blue_copy)
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    fs::remove_file(moved_dir.join("sakuhin_assets").join(&blue_copy_name)).unwrap();
    let listed = mcp.call("list_missing_assets", json!({ "project_path": moved_sht }));
    assert_eq!(listed["missing_count"], 1, "{listed}");
    let users = users_of(&listed, &blue_copy_name);
    let kinds: Vec<&str> = users.iter().map(|u| u["kind"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"media_asset"), "{users:?}");
    assert!(
        users
            .iter()
            .any(|u| u["kind"] == "timeline_clip" && u["id"] == "c_blue" && u["track_id"] == "v1"),
        "{users:?}"
    );
}

#[test]
fn scenario2_relink_missing_assets_after_the_asset_folders_were_moved() {
    let ws = Workspace::new("relink");
    let red = ws.path("stills/photo.png");
    let blue = ws.path("other/photo.png");
    let tone = ws.path("music/tone.wav");
    let jingle = ws.path("music/jingle.wav");
    write_png(&red, [255, 0, 0, 255]);
    write_png(&blue, [0, 0, 255, 255]);
    write_wav(&tone, 440.0, 2.0);
    write_wav(&jingle, 880.0, 1.0);
    let sht = ws.path("project/b.sht");
    let p = s(&sht);
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let mcp = Mcp::new(&app);
        mcp.call(
            "create_project",
            json!({ "project_path": p, "name": "b", "width": 64, "height": 36, "fps": 10 }),
        );
        mcp.call(
            "add_media_assets",
            json!({ "project_path": p, "paths": [s(&red), s(&blue), s(&tone), s(&jingle)] }),
        );
        for (id, src, start) in [("c_red", &red, 0), ("c_blue", &blue, 1000)] {
            mcp.call(
                "add_timeline_clip",
                json!({ "project_path": p, "track_id": "v1", "id": id, "name": id,
                        "source_path": s(src), "start_ms": start, "duration_ms": 1000,
                        "placement_mode": "exact" }),
            );
        }
        mcp.call(
            "add_timeline_clip",
            json!({ "project_path": p, "track_id": "a_bgm", "id": "bgm", "name": "tone",
                    "source_path": s(&tone), "start_ms": 0, "duration_ms": 2000,
                    "placement_mode": "exact" }),
        );
    }
    let saved = fs::read_to_string(&sht).unwrap();
    assert!(
        saved.contains(&s(&red)),
        "assets outside the project folder keep their original location"
    );
    let content_before = work_content(&sht);

    // 素材フォルダを移す。jingle.wav は同じ名前で大きさの違う別のファイルに置き換わっている
    let moved = ws.path("整理後");
    fs::create_dir_all(&moved).unwrap();
    for dir in ["stills", "other", "music"] {
        fs::rename(ws.path(dir), moved.join(dir)).unwrap();
    }
    write_wav(&moved.join("music/jingle.wav"), 880.0, 1.5);

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = Mcp::new(&app);
    let inspected = mcp.call("inspect_project", json!({ "project_path": p }));
    assert_eq!(inspected["missing_assets"].as_array().unwrap().len(), 4);
    let listed = mcp.call("list_missing_assets", json!({ "project_path": p }));
    assert_eq!(listed["missing_count"], 4, "{listed}");
    let mut expected = vec![s(&red), s(&blue), s(&tone), s(&jingle)];
    expected.sort();
    assert_eq!(missing_paths(&listed), expected);
    let red_users = listed["missing"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["path"] == s(&red))
        .unwrap()["used_by"]
        .clone();
    assert!(red_users
        .as_array()
        .unwrap()
        .iter()
        .any(|u| u["kind"] == "timeline_clip" && u["id"] == "c_red" && u["name"] == "c_red"));
    assert!(red_users
        .as_array()
        .unwrap()
        .iter()
        .any(|u| u["kind"] == "media_asset"));

    // 失敗: 差し替え先が存在しない／使っていない場所／指定なし → 何も書き換わらない
    let untouched = fs::read_to_string(&sht).unwrap();
    mcp.call_err(
        "relink_missing_assets",
        json!({ "project_path": p, "replacements": [
            { "from": s(&tone), "to": s(&moved.join("music/tone.wav")) },
            { "from": s(&red), "to": s(&moved.join("stills/nothing.png")) }
        ] }),
    );
    mcp.call_err(
        "relink_missing_assets",
        json!({ "project_path": p, "replacements": [
            { "from": s(&ws.path("never/used.png")), "to": s(&moved.join("stills/photo.png")) }
        ] }),
    );
    mcp.call_err("relink_missing_assets", json!({ "project_path": p }));
    assert_eq!(fs::read_to_string(&sht).unwrap(), untouched);

    // 3〜5. 移した先のフォルダから同じ名前で探す
    let relinked = mcp.call(
        "relink_missing_assets",
        json!({ "project_path": p, "search_dir": s(&moved) }),
    );
    let relinked_from: Vec<&str> = relinked["relinked"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["from"].as_str().unwrap())
        .collect();
    assert_eq!(relinked_from, vec![s(&tone).as_str()], "{relinked}");
    let ambiguous = relinked["ambiguous"].as_array().unwrap();
    assert_eq!(
        ambiguous.len(),
        2,
        "both photo.png references are ambiguous: {relinked}"
    );
    for entry in ambiguous {
        assert_eq!(entry["candidates"].as_array().unwrap().len(), 2);
    }
    let confirm = relinked["needs_confirmation"].as_array().unwrap();
    assert_eq!(confirm.len(), 1, "{relinked}");
    assert_eq!(confirm[0]["path"], s(&jingle));
    assert_ne!(
        confirm[0]["expected_size_bytes"],
        confirm[0]["candidate_size_bytes"]
    );
    assert_eq!(relinked["still_missing"].as_array().unwrap().len(), 3);

    // 6. 候補から選んで明示的につなぎ直す
    mcp.call(
        "relink_missing_assets",
        json!({ "project_path": p, "replacements": [
            { "from": s(&red), "to": s(&moved.join("stills/photo.png")) },
            { "from": s(&blue), "to": s(&moved.join("other/photo.png")) },
            { "from": s(&jingle), "to": s(&moved.join("music/jingle.wav")) }
        ] }),
    );

    // 7. 起動し直しても欠けがなく、取り違えずに仕上げられる
    drop(mcp);
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = Mcp::new(&app);
    let listed = mcp.call("list_missing_assets", json!({ "project_path": p }));
    assert_eq!(listed["missing_count"], 0, "{listed}");
    assert_eq!(
        work_content(&sht),
        content_before,
        "only asset references changed"
    );
    for (ms, expect) in [(500, [255, 0, 0]), (1500, [0, 0, 255])] {
        let frame = ws.path(&format!("relinked_{ms}.png"));
        mcp.call(
            "render_timeline_frame",
            json!({ "project_path": p, "time_ms": ms, "output_path": s(&frame) }),
        );
        assert_color(
            &format!("relinked frame at {ms}ms"),
            center_pixel(&frame),
            expect,
        );
    }
    let video = ws.path("relinked.mp4");
    let exported = mcp.call(
        "export_video",
        json!({ "project_path": p, "output_path": s(&video) }),
    );
    assert_eq!(exported["executed_ffmpeg"], true, "{exported}");
    assert!(video.is_file());
}

#[test]
fn scenario3_projects_saved_before_this_change_still_open() {
    let ws = Workspace::new("legacy");
    let red = ws.path("legacy/assets/red.png");
    let outside = ws.path("elsewhere/blue.png");
    write_png(&red, [255, 0, 0, 255]);
    write_png(&outside, [0, 0, 255, 255]);
    let sht = ws.path("legacy/c.sht");
    let p = s(&sht);
    {
        let app = ShitateyaApp::with_in_memory_presets();
        let mcp = Mcp::new(&app);
        mcp.call(
            "create_project",
            json!({ "project_path": p, "name": "c", "width": 64, "height": 36 }),
        );
        mcp.call(
            "add_layer",
            json!({ "project_path": p, "name": "Blue", "kind": "image", "source_path": s(&outside) }),
        );
        mcp.call(
            "add_layer",
            json!({ "project_path": p, "name": "Red", "kind": "image", "source_path": s(&red) }),
        );
    }
    // 以前の版の保存形式（すべて絶対パス）に戻す
    let saved = fs::read_to_string(&sht).unwrap();
    assert!(
        saved.contains("\"assets/red.png\""),
        "inside assets are recorded relatively"
    );
    fs::write(
        &sht,
        saved.replace("\"assets/red.png\"", &format!("{:?}", s(&red))),
    )
    .unwrap();

    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = Mcp::new(&app);
    let listed = mcp.call("list_missing_assets", json!({ "project_path": p }));
    assert_eq!(listed["missing_count"], 0, "{listed}");
    let out = ws.path("legacy.png");
    mcp.call(
        "export_image",
        json!({ "project_path": p, "output_path": s(&out) }),
    );
    assert_color("legacy export", center_pixel(&out), [255, 0, 0]);

    // 保存し直すと、フォルダの中だけ相対、外は元の場所のまま
    mcp.call(
        "rename_layer",
        json!({ "project_path": p, "layer_id": "layer_0002", "new_name": "Red photo" }),
    );
    let resaved = fs::read_to_string(&sht).unwrap();
    assert!(resaved.contains("\"assets/red.png\""), "{resaved}");
    assert!(resaved.contains(&format!("{:?}", s(&outside))), "{resaved}");
}

#[cfg(unix)]
fn set_readonly(dir: &Path, readonly: bool) {
    use std::os::unix::fs::PermissionsExt;
    let mode = if readonly { 0o555 } else { 0o755 };
    fs::set_permissions(dir, fs::Permissions::from_mode(mode)).unwrap();
}

#[cfg(not(unix))]
fn set_readonly(dir: &Path, readonly: bool) {
    let mut perms = fs::metadata(dir).unwrap().permissions();
    perms.set_readonly(readonly);
    fs::set_permissions(dir, perms).unwrap();
}
