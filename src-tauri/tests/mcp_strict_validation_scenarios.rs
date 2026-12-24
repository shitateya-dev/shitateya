//! 利用者シナリオ: AI エージェントが指定の書き方を誤っても黙って無視しない（Issue #79）
//!
//! 正本は `docs/system/scenarios/mcp-strict-validation.md`。
//! 実 MCP サーバー入口（`McpSession` の `tools/list` / `tools/call`）を通して、
//! Photo ツール・Timeline ツール・Audio/Subtitle/Preset/Batch ツール、さらに全 86 ツール網羅で、
//! 文字列の真偽値・文字列の数値・不正な入れ子オブジェクト・未知／誤記パラメータが
//! 明確なフィールド名付きエラーで拒否され、メモリ上のプロジェクト状態も
//! ディスク上の `.sht` ファイルも 1 バイトも変わらないことを検証する。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::{json, Map, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

static SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya_issue79_{label}_{}_{seq}",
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
        self.path(name).to_string_lossy().to_string()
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

fn write_png(path: &Path) {
    RgbaImage::from_pixel(32, 32, Rgba([60, 140, 220, 255]))
        .save_with_format(path, ImageFormat::Png)
        .expect("write png");
}

fn write_wav(path: &Path) {
    let sample_rate: u32 = 8_000;
    let samples = sample_rate as usize;
    let data_bytes = (samples * 2) as u32;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..samples {
        let t = i as f64 / f64::from(sample_rate);
        let v = ((2.0 * std::f64::consts::PI * 440.0 * t).sin() * 8_000.0) as i16;
        wav.extend_from_slice(&v.to_le_bytes());
    }
    fs::write(path, wav).expect("write wav");
}

struct BaselineProject {
    project_path: String,
    png_path: String,
    wav_path: String,
    layer_id: String,
}

fn setup_baseline(dir: &ScratchDir, mcp: &McpClient<'_>) -> BaselineProject {
    let project_path = dir.path_str("strict_baseline.sht");
    let png = dir.path("sample.png");
    let wav = dir.path("sample.wav");
    write_png(&png);
    write_wav(&wav);
    let png_path = png.to_string_lossy().to_string();
    let wav_path = wav.to_string_lossy().to_string();

    mcp.call_ok(
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Strict Validation Baseline",
            "width": 640,
            "height": 360,
            "fps": 30
        }),
    );
    let added = mcp.call_ok(
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Hero Photo",
            "kind": "image",
            "source_path": png_path
        }),
    );
    let layer_id = added["added_layer_id"]
        .as_str()
        .expect("added_layer_id")
        .to_string();

    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "placement_mode": "exact",
            "id": "clip_main",
            "name": "Main Video",
            "source_path": png_path,
            "start_ms": 0,
            "duration_ms": 3000
        }),
    );
    mcp.call_ok(
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "placement_mode": "exact",
            "id": "clip_bgm",
            "name": "BGM",
            "source_path": wav_path,
            "start_ms": 0,
            "duration_ms": 3000
        }),
    );
    mcp.call_ok(
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_intro",
            "start_ms": 0,
            "end_ms": 2000,
            "text": "テスト字幕"
        }),
    );

    BaselineProject {
        project_path,
        png_path,
        wav_path,
        layer_id,
    }
}

/// シナリオ 1:
/// Photo 系ツールで文字列真偽値・文字列数値・不正な `levels` / `hsl` / `transform` / 誤記キーを
/// 渡すとフィールド名付きエラーが返り、メモリ状態も `.sht` バイト列も不変であること。
/// さらに正しい書き方でやり直すと正常反映されること（`levels: null` での解除も含む）。
#[test]
fn scenario_photo_tools_reject_malformed_args_without_mutation_and_accept_valid_retry() {
    let dir = ScratchDir::new("photo_strict");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let base = setup_baseline(&dir, &mcp);

    let before_bytes = fs::read(&base.project_path).expect("read baseline .sht");
    let before_state = mcp.call_ok(
        "inspect_project",
        json!({ "project_path": base.project_path }),
    );

    let cases: Vec<(&str, Value, &[&str])> = vec![
        // add_layer: wrong type & typo key
        (
            "add_layer",
            json!({ "project_path": base.project_path, "name": "Bad", "kind": 123 }),
            &["kind"],
        ),
        (
            "add_layer",
            json!({ "project_path": base.project_path, "name": "Bad", "layer_kind": "image" }),
            &["layer_kind", "kind"],
        ),
        // add_text_layer: string number, bad wrapper, typo
        (
            "add_text_layer",
            json!({ "project_path": base.project_path, "name": "T", "text": "Hi", "font_size": "48" }),
            &["font_size"],
        ),
        (
            "add_text_layer",
            json!({ "project_path": base.project_path, "name": "T", "spec": "not_an_object" }),
            &["spec"],
        ),
        // add_shape_layer: string number & unknown key
        (
            "add_shape_layer",
            json!({ "project_path": base.project_path, "name": "S", "corner_radius": "12" }),
            &["corner_radius"],
        ),
        // set_layer_locked: string boolean
        (
            "set_layer_locked",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "locked": "true" }),
            &["locked"],
        ),
        // set_layer_transform: string number, string bool, bad wrapper, typo in wrapper
        (
            "set_layer_transform",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "offset_x": "10" }),
            &["offset_x"],
        ),
        (
            "set_layer_transform",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "flip_x": "true" }),
            &["flip_x"],
        ),
        (
            "set_layer_transform",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "transform": "bad" }),
            &["transform"],
        ),
        (
            "set_layer_transform",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "transform": { "rot": 15 } }),
            &["rot"],
        ),
        // add_layer_effect: string bool, string radius, bad wrapper
        (
            "add_layer_effect",
            json!({
                "project_path": base.project_path,
                "layer_id": base.layer_id,
                "id": "fx1",
                "type": "blur",
                "radius": "6"
            }),
            &["radius"],
        ),
        (
            "add_layer_effect",
            json!({
                "project_path": base.project_path,
                "layer_id": base.layer_id,
                "id": "fx1",
                "type": "blur",
                "radius": 6,
                "enabled": "false"
            }),
            &["enabled"],
        ),
        // update_layer: string bool, string number, malformed levels/hsl, typo key
        (
            "update_layer",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "visible": "false" }),
            &["visible"],
        ),
        (
            "update_layer",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "opacity": "0.5" }),
            &["opacity"],
        ),
        (
            "update_layer",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "locked": 1 }),
            &["locked"],
        ),
        (
            "update_layer",
            json!({ "project_path": base.project_path, "layer_id": base.layer_id, "visble": false }),
            &["visble", "visible"],
        ),
        (
            "update_layer",
            json!({
                "project_path": base.project_path,
                "layer_id": base.layer_id,
                "adjustment": { "levels": { "rgb": { "in_black": "bad" } } }
            }),
            &["levels", "in_black"],
        ),
        // apply_adjustment: flat/malformed levels & hsl, string exposure, typo key
        (
            "apply_adjustment",
            json!({ "project_path": base.project_path, "exposure": "0.5" }),
            &["exposure"],
        ),
        (
            "apply_adjustment",
            json!({ "project_path": base.project_path, "levels": { "in_black": 10 } }),
            &["in_black", "levels", "rgb"],
        ),
        (
            "apply_adjustment",
            json!({ "project_path": base.project_path, "levels": { "rgb": { "in_black": "10" } } }),
            &["levels", "in_black"],
        ),
        (
            "apply_adjustment",
            json!({ "project_path": base.project_path, "hsl": { "red": { "hue": "15" } } }),
            &["hsl", "hue"],
        ),
        (
            "apply_adjustment",
            json!({ "project_path": base.project_path, "hsl": { "cyan": { "hue": 10 } } }),
            &["cyan", "hsl"],
        ),
        (
            "apply_adjustment",
            json!({ "project_path": base.project_path, "exposre": 0.4 }),
            &["exposre", "exposure"],
        ),
        // apply_crop / set_tone_curve / set_color_wheels / set_selection / brush / media assets
        (
            "apply_crop",
            json!({ "project_path": base.project_path, "clear": "true" }),
            &["clear"],
        ),
        (
            "apply_crop",
            json!({ "project_path": base.project_path, "width": "100", "height": 100 }),
            &["width"],
        ),
        (
            "set_tone_curve",
            json!({ "project_path": base.project_path, "reset": "true" }),
            &["reset"],
        ),
        (
            "set_tone_curve",
            json!({ "project_path": base.project_path, "rgb": [{ "x": "0.5", "y": 0.5 }] }),
            &["x"],
        ),
        (
            "set_color_wheels",
            json!({ "project_path": base.project_path, "reset": "false" }),
            &["reset"],
        ),
        (
            "set_color_wheels",
            json!({ "project_path": base.project_path, "gain": { "r": "0.1" } }),
            &["r"],
        ),
        (
            "set_color_wheels",
            json!({ "project_path": base.project_path, "gain": { "red": 0.1 } }),
            &["red"],
        ),
        (
            "set_selection",
            json!({ "project_path": base.project_path, "clear": "true" }),
            &["clear"],
        ),
        (
            "set_selection",
            json!({ "project_path": base.project_path, "width": 50, "height": 50, "inverted": "true" }),
            &["inverted"],
        ),
        (
            "append_layer_brush_stroke",
            json!({
                "project_path": base.project_path,
                "layer_id": base.layer_id,
                "radius_px": "10",
                "points": [[10, 10], [20, 20]]
            }),
            &["radius_px"],
        ),
        (
            "add_media_assets",
            json!({ "project_path": base.project_path, "paths": [base.png_path, 123] }),
            &["paths[1]"],
        ),
    ];

    for (tool, args, expected_tokens) in cases {
        let msg = mcp.call_err(tool, args);
        for token in expected_tokens {
            assert!(
                msg.contains(token),
                "tool '{tool}' error must contain '{token}', got: {msg}"
            );
        }
    }

    // メモリ上の状態もディスク上の .sht も 1 バイトも変わっていない
    assert_eq!(
        fs::read(&base.project_path).expect("read .sht after photo rejections"),
        before_bytes,
        "on-disk .sht must be byte-for-byte unchanged after rejected Photo calls"
    );
    let after_reject_state = mcp.call_ok(
        "inspect_project",
        json!({ "project_path": base.project_path }),
    );
    assert_eq!(after_reject_state, before_state);

    // 正しい書き方でやり直すと成功し反映される（levels / hsl 設定と null クリアも確認）
    let applied = mcp.call_ok(
        "apply_adjustment",
        json!({
            "project_path": base.project_path,
            "exposure": 0.35,
            "levels": { "rgb": { "in_black": 12.0, "gamma": 1.15, "in_white": 245.0 } },
            "hsl": { "red": { "hue": 10.0, "saturation": 15.0, "lightness": 0.0 } }
        }),
    );
    assert_eq!(applied["project"]["master_adjustment"]["exposure"], 0.35);
    assert_eq!(
        applied["project"]["master_adjustment"]["levels"]["rgb"]["in_black"],
        12.0
    );
    assert_eq!(
        applied["project"]["master_adjustment"]["hsl"]["red"]["hue"],
        10.0
    );

    let cleared = mcp.call_ok(
        "apply_adjustment",
        json!({
            "project_path": base.project_path,
            "levels": null,
            "hsl": null
        }),
    );
    assert!(cleared["project"]["master_adjustment"]["levels"].is_null());
    assert!(cleared["project"]["master_adjustment"]["hsl"].is_null());
}

/// シナリオ 2:
/// Timeline / Audio / Subtitle / Preset / Export / Batch ツールで文字列真偽値・文字列数値・
/// 不正な入れ子・誤記キーを渡すと明確なエラーで拒否され、メモリ状態も `.sht` バイト列も不変であること。
/// さらに `batch_edit` の途中手順の型誤りも完全ロールバックされること。
#[test]
fn scenario_timeline_audio_subtitle_and_batch_reject_malformed_args_without_mutation() {
    let dir = ScratchDir::new("timeline_strict");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let base = setup_baseline(&dir, &mcp);

    let before_bytes = fs::read(&base.project_path).expect("read baseline .sht");
    let before_state = mcp.call_ok(
        "inspect_project",
        json!({ "project_path": base.project_path }),
    );

    let cases: Vec<(&str, Value, &[&str])> = vec![
        // add_timeline_clip
        (
            "add_timeline_clip",
            json!({
                "project_path": base.project_path,
                "track_id": "v1",
                "id": "c_bad_bool",
                "name": "Bad Bool",
                "source_path": base.png_path,
                "duration_ms": 2000,
                "muted": "true"
            }),
            &["muted"],
        ),
        (
            "add_timeline_clip",
            json!({
                "project_path": base.project_path,
                "track_id": "v1",
                "id": "c_bad_dur",
                "name": "Bad Dur",
                "source_path": base.png_path,
                "duration_ms": "2000"
            }),
            &["duration_ms"],
        ),
        (
            "add_timeline_clip",
            json!({
                "project_path": base.project_path,
                "track_id": "v1",
                "id": "c_bad_typo",
                "name": "Bad Typo",
                "source_path": base.png_path,
                "duration_ms": 2000,
                "mute": true
            }),
            &["mute", "muted"],
        ),
        (
            "add_timeline_clip",
            json!({
                "project_path": base.project_path,
                "track_id": "v1",
                "id": "c_bad_tf",
                "name": "Bad Transform",
                "source_path": base.png_path,
                "duration_ms": 2000,
                "transform": { "opacity": "0.5" }
            }),
            &["opacity"],
        ),
        // set_track_state
        (
            "set_track_state",
            json!({ "project_path": base.project_path, "track_id": "v1", "muted": "true" }),
            &["muted"],
        ),
        (
            "set_track_state",
            json!({ "project_path": base.project_path, "track_id": "v1", "solo": "false" }),
            &["solo"],
        ),
        (
            "set_track_state",
            json!({ "project_path": base.project_path, "track_id": "v1", "visible": 1 }),
            &["visible"],
        ),
        (
            "set_track_state",
            json!({ "project_path": base.project_path, "track_id": "a_bgm", "volume_db": "-6" }),
            &["volume_db"],
        ),
        // set_clip_audio_mix / set_track_audio_mix
        (
            "set_clip_audio_mix",
            json!({ "project_path": base.project_path, "clip_id": "clip_main", "muted": "true" }),
            &["muted"],
        ),
        (
            "set_clip_audio_mix",
            json!({ "project_path": base.project_path, "clip_id": "clip_main", "audio_gain_db": "-6" }),
            &["audio_gain_db"],
        ),
        (
            "set_clip_audio_mix",
            json!({ "project_path": base.project_path, "clip_id": "clip_main", "fade_in_ms": "500" }),
            &["fade_in_ms"],
        ),
        (
            "set_clip_audio_mix",
            json!({ "project_path": base.project_path, "clip_id": "clip_main", "mute": true }),
            &["mute", "muted"],
        ),
        (
            "set_track_audio_mix",
            json!({ "project_path": base.project_path, "track_id": "a_bgm", "gain_db": "-3" }),
            &["gain_db"],
        ),
        // update_clip_transform / update_clip_adjustment / set_clip_transition
        (
            "update_clip_transform",
            json!({ "project_path": base.project_path, "track_id": "v1", "clip_id": "clip_main", "opacity": "0.5" }),
            &["opacity"],
        ),
        (
            "update_clip_transform",
            json!({
                "project_path": base.project_path,
                "track_id": "v1",
                "clip_id": "clip_main",
                "transform": { "opac": 0.5 }
            }),
            &["opac", "opacity"],
        ),
        (
            "update_clip_adjustment",
            json!({ "project_path": base.project_path, "track_id": "v1", "clip_id": "clip_main", "exposure": "0.4" }),
            &["exposure"],
        ),
        (
            "set_clip_transition",
            json!({ "project_path": base.project_path, "track_id": "v1", "clip_id": "clip_main", "clear": "true" }),
            &["clear"],
        ),
        // keyframes / effects / ducking / subtitles
        (
            "upsert_clip_keyframe",
            json!({
                "project_path": base.project_path,
                "track_id": "v1",
                "clip_id": "clip_main",
                "id": "kf1",
                "property": "opacity",
                "time_ms": "500",
                "value": 0.5
            }),
            &["time_ms"],
        ),
        (
            "add_clip_effect",
            json!({
                "project_path": base.project_path,
                "track_id": "v1",
                "clip_id": "clip_main",
                "id": "ef1",
                "kind": "gaussian_blur",
                "intensity": 0.5,
                "enabled": "true"
            }),
            &["enabled"],
        ),
        (
            "upsert_ducking_rule",
            json!({
                "project_path": base.project_path,
                "id": "duck1",
                "trigger_track_id": "v1",
                "target_track_id": "a_bgm",
                "attenuation_db": -12.0,
                "enabled": "false"
            }),
            &["enabled"],
        ),
        (
            "upsert_subtitle_cue",
            json!({
                "project_path": base.project_path,
                "track_id": "sub_1",
                "id": "cue_bad",
                "start_ms": 0,
                "end_ms": 1000,
                "text": "Bad style",
                "style": { "font_size": "36" }
            }),
            &["font_size"],
        ),
        (
            "upsert_subtitle_cue",
            json!({
                "project_path": base.project_path,
                "track_id": "sub_1",
                "id": "cue_bad2",
                "start_ms": 0,
                "end_ms": 1000,
                "text": "Bad style key",
                "style": { "fontSize": 36 }
            }),
            &["fontSize", "font_size"],
        ),
        (
            "import_subtitles_srt",
            json!({
                "project_path": base.project_path,
                "track_id": "sub_1",
                "srt": "1\n00:00:00,000 --> 00:00:01,000\nHi\n",
                "replace_existing": "true"
            }),
            &["replace_existing"],
        ),
        // adjustment clip / audio split / speed ramp / styled transition / markers / export / relink
        (
            "upsert_adjustment_clip",
            json!({
                "project_path": base.project_path,
                "id": "adj1",
                "name": "Adj",
                "start_ms": 0,
                "duration_ms": 1000,
                "enabled": "true"
            }),
            &["enabled"],
        ),
        (
            "set_audio_split_edit",
            json!({
                "project_path": base.project_path,
                "clip_id": "clip_main",
                "detached": "true"
            }),
            &["detached"],
        ),
        (
            "set_clip_speed_ramp",
            json!({
                "project_path": base.project_path,
                "clip_id": "clip_main",
                "keyframes": [{ "time_ms": 0, "speed": "2.0" }]
            }),
            &["speed"],
        ),
        (
            "set_styled_transition",
            json!({
                "project_path": base.project_path,
                "clip_id": "clip_main",
                "style": "white_flash",
                "duration_ms": "400"
            }),
            &["duration_ms"],
        ),
        (
            "add_timeline_marker",
            json!({
                "project_path": base.project_path,
                "id": "m1",
                "time_ms": "1000"
            }),
            &["time_ms"],
        ),
        (
            "detect_audio_beats_to_markers",
            json!({
                "project_path": base.project_path,
                "source_path": base.wav_path,
                "replace_existing_beats": "true"
            }),
            &["replace_existing_beats"],
        ),
        (
            "export_video",
            json!({
                "project_path": base.project_path,
                "output_path": dir.path_str("never.mp4"),
                "include_subtitles": "false"
            }),
            &["include_subtitles"],
        ),
        (
            "relink_missing_assets",
            json!({
                "project_path": base.project_path,
                "search_directory": "/tmp"
            }),
            &["search_directory", "search_dir"],
        ),
        // non-project tools: recipes / presets / batch_edit envelope
        (
            "get_editing_recipes",
            json!({ "category": 123 }),
            &["category"],
        ),
        (
            "get_editing_recipes",
            json!({ "cat": "photo" }),
            &["cat", "category"],
        ),
        (
            "list_presets",
            json!({ "builtin_only": "true" }),
            &["builtin_only"],
        ),
        (
            "tune_preset",
            json!({
                "base_preset_id": "builtin_transition_whip_zoom_in",
                "save": "true"
            }),
            &["save"],
        ),
        (
            "save_custom_macro",
            json!({
                "id": "bad_macro",
                "name": "Bad Macro",
                "color_grade": { "sat": -1.0 }
            }),
            &["sat", "saturation"],
        ),
        (
            "import_preset_json",
            json!({ "raw_json": "{}", "overwrite": "true" }),
            &["overwrite"],
        ),
        (
            "batch_edit",
            json!({
                "project_path": base.project_path,
                "response_mode": 123,
                "steps": [{ "tool": "inspect_project", "arguments": {} }]
            }),
            &["response_mode"],
        ),
        (
            "batch_edit",
            json!({
                "project_path": base.project_path,
                "dry_run": "true",
                "steps": [{ "tool": "inspect_project", "arguments": {} }]
            }),
            &["dry_run"],
        ),
        (
            "batch_edit",
            json!({
                "project_path": base.project_path,
                "mode": "compact",
                "steps": [{ "tool": "inspect_project", "arguments": {} }]
            }),
            &["mode"],
        ),
        // batch_edit where step 0 mutates and step 1 has string bool -> rejected with 0 side effects!
        (
            "batch_edit",
            json!({
                "project_path": base.project_path,
                "stop_on_error": true,
                "steps": [
                    {
                        "label": "Valid layer add",
                        "tool": "add_layer",
                        "arguments": {
                            "name": "Temp Batch Layer",
                            "kind": "solid_fill",
                            "fill_hex": "#334155"
                        }
                    },
                    {
                        "label": "Wrong type muted",
                        "tool": "set_clip_audio_mix",
                        "arguments": { "clip_id": "clip_main", "muted": "true" }
                    }
                ]
            }),
            &["muted"],
        ),
    ];

    for (tool, args, expected_tokens) in cases {
        let msg = mcp.call_err(tool, args);
        for token in expected_tokens {
            assert!(
                msg.contains(token),
                "tool '{tool}' error must contain '{token}', got: {msg}"
            );
        }
    }

    assert_eq!(
        fs::read(&base.project_path).expect("read .sht after timeline rejections"),
        before_bytes,
        "on-disk .sht must remain byte-for-byte identical after all rejected Timeline/Batch calls"
    );
    let after_reject_state = mcp.call_ok(
        "inspect_project",
        json!({ "project_path": base.project_path }),
    );
    assert_eq!(after_reject_state, before_state);

    // 正しい書き方でやり直すと成功し反映される
    let muted = mcp.call_ok(
        "set_clip_audio_mix",
        json!({
            "project_path": base.project_path,
            "clip_id": "clip_main",
            "muted": true,
            "audio_gain_db": -4.5,
            "fade_in_ms": 250
        }),
    );
    let clip = muted["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .flat_map(|t| t["clips"].as_array().cloned().unwrap_or_default())
        .find(|c| c["id"] == "clip_main")
        .expect("clip_main");
    assert_eq!(clip["muted"], true);
    assert_eq!(clip["audio_gain_db"], -4.5);
    assert_eq!(clip["fade_in_ms"], 250);
}

/// シナリオ 3（全 86 ツール網羅検証）:
/// `tools/list` に並ぶ全 86 ツールすべてについて、
/// (1) 未知パラメータ名を渡すと必ずエラーになりその名前が返ること、
/// (2) `inputSchema.properties` に宣言された各 boolean / integer / number / string / array / object に
///     誤った型を渡すと 1 つも成功にならず、メモリ状態も `.sht` ファイルも変わらないこと。
#[test]
fn scenario_all_86_mcp_tools_reject_wrong_types_and_unknown_keys_without_mutating_project() {
    let dir = ScratchDir::new("all_86_sweep");
    let app = ShitateyaApp::with_in_memory_presets();
    let mcp = McpClient::new(&app);
    let base = setup_baseline(&dir, &mcp);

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
        150,
        "expected exact 150 MCP tools (147 catalog + 3 discovery meta-tools) in full mode tools/list, got {}",
        tools.len()
    );

    let before_bytes = fs::read(&base.project_path).expect("read baseline .sht");
    let before_state = mcp.call_ok(
        "inspect_project",
        json!({ "project_path": base.project_path }),
    );

    let mut checked_properties = 0usize;

    for tool in tools {
        let name = tool["name"].as_str().expect("tool name");
        let props = tool["inputSchema"]["properties"]
            .as_object()
            .expect("tool properties");
        let required: Vec<&str> = tool["inputSchema"]["required"]
            .as_array()
            .map(|arr| arr.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();

        // Build a base argument map containing valid placeholder values for required fields
        let build_valid_required = || -> Map<String, Value> {
            let mut map = Map::new();
            for &req in &required {
                let prop_type = props
                    .get(req)
                    .and_then(|p| p.get("type"))
                    .and_then(Value::as_str)
                    .unwrap_or("string");
                let val = match req {
                    "project_path" => json!(base.project_path),
                    "layer_id" => json!(base.layer_id),
                    "track_id" | "from_track_id" | "to_track_id" | "trigger_track_id" => {
                        json!("v1")
                    }
                    "target_track_id" => json!("a_bgm"),
                    "clip_id" => json!("clip_main"),
                    "source_path" | "psd_path" | "output_path" => json!(base.png_path),
                    "base_preset_id" | "source_id" | "preset_id" => {
                        json!("builtin_transition_whip_zoom_in")
                    }
                    "paths" => json!([base.png_path]),
                    "steps" => {
                        json!([{ "tool": "inspect_project", "arguments": { "project_path": base.project_path } }])
                    }
                    "points" => json!([[10.0, 10.0], [20.0, 20.0]]),
                    "raw_json" => json!("{}"),
                    "srt" => json!("1\n00:00:00,000 --> 00:00:01,000\nHi\n"),
                    _ => match prop_type {
                        "string" => {
                            if let Some(first_enum) = props
                                .get(req)
                                .and_then(|p| p.get("enum"))
                                .and_then(Value::as_array)
                                .and_then(|a| a.first())
                                .cloned()
                            {
                                first_enum
                            } else {
                                json!("valid_value")
                            }
                        }
                        "integer" => json!(1000),
                        "number" => json!(1.0),
                        "boolean" => json!(true),
                        "array" => json!([]),
                        "object" => json!({}),
                        _ => json!("valid_value"),
                    },
                };
                map.insert(req.to_string(), val);
            }
            map
        };

        // (1) Unknown/misspelled parameter key must fail on EVERY one of the 86 tools
        let mut unknown_args = build_valid_required();
        unknown_args.insert("totally_unknown_typo_key".to_string(), json!(1));
        let unknown_err = mcp.call_err(name, Value::Object(unknown_args));
        assert!(
            unknown_err.contains("totally_unknown_typo_key"),
            "tool '{name}' must name unknown key in error: {unknown_err}"
        );

        // (2) Every typed property in inputSchema.properties must reject a wrong-type value
        for (prop_name, prop_schema) in props {
            let Some(expected_type) = prop_schema.get("type").and_then(Value::as_str) else {
                continue;
            };
            let wrong_value = match expected_type {
                "boolean" => json!("true"),
                "integer" => json!("123"),
                "number" => json!("0.5"),
                "string" => json!(12345),
                "array" => json!("not_an_array"),
                "object" => json!(12345),
                _ => continue,
            };

            let mut args = build_valid_required();
            // For tools with clear/reset flags that skip other params when true, ensure we don't set clear/reset
            args.insert(prop_name.clone(), wrong_value);

            let err = mcp.call_err(name, Value::Object(args));
            assert!(
                err.contains(prop_name),
                "tool '{name}' with wrong-type '{prop_name}' must name '{prop_name}' in error: {err}"
            );
            checked_properties += 1;
        }
    }

    assert!(
        checked_properties >= 250,
        "expected comprehensive sweep over 250+ schema properties across 86 tools, checked {checked_properties}"
    );

    // 86 ツール全件の異常呼び出しを浴びせた後も、メモリ状態も .sht も 1 バイトも変わっていない！
    assert_eq!(
        fs::read(&base.project_path).expect("read .sht after 86-tool sweep"),
        before_bytes,
        "on-disk .sht must remain byte-for-byte identical after full 86-tool invalid-arg sweep"
    );
    let after_sweep_state = mcp.call_ok(
        "inspect_project",
        json!({ "project_path": base.project_path }),
    );
    assert_eq!(after_sweep_state, before_state);
}
