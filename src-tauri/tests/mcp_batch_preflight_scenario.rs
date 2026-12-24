//! 利用者シナリオ: AI エージェント連続編集の原子的ロールバック・書き出し前プリフライト点検・
//! 軽量応答モード・候補／許容範囲付きエラー案内（Issue #95）
//!
//! 実 MCP サーバー入口（`shitateya_lib::headless::McpSession`）を通して、
//! 4 つのクローズ条件すべてを実 `.sht` ファイルと実素材でエンドツーエンド検証する。

use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::media_binaries::{is_media_binary_available, MediaBinary};
use shitateya_lib::headless::McpSession;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "shitateya_mcp_issue95_{label}_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    fn path_str(&self, name: &str) -> String {
        self.path(name).to_string_lossy().to_string()
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn call_raw(session: &McpSession<'_>, id: u32, name: &str, args: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": { "name": name, "arguments": args }
    });
    session
        .handle_line(&req.to_string())
        .expect("MCP tools/call responds")
}

fn call_ok(session: &McpSession<'_>, id: u32, name: &str, args: Value) -> Value {
    let resp = call_raw(session, id, name, args);
    assert_eq!(
        resp["result"]["isError"], false,
        "MCP tool '{name}' failed unexpectedly: {resp}"
    );
    resp["result"]["structuredContent"].clone()
}

fn write_valid_png(path: &PathBuf) {
    let img = image::RgbaImage::from_pixel(32, 32, image::Rgba([40, 120, 220, 255]));
    img.save(path).expect("write valid PNG asset");
}

fn write_valid_wav(path: &PathBuf, duration_sec: u32) {
    let sample_rate: u32 = 22_050;
    let num_samples = (sample_rate * duration_sec) as usize;
    let mut pcm: Vec<i16> = Vec::with_capacity(num_samples);
    for i in 0..num_samples {
        let t = i as f64 / f64::from(sample_rate);
        let sample = (2.0 * std::f64::consts::PI * 440.0 * t).sin() * 0.3;
        pcm.push((sample * f64::from(i16::MAX)) as i16);
    }
    let data_bytes = (pcm.len() * 2) as u32;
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
    for s in pcm {
        wav.extend_from_slice(&s.to_le_bytes());
    }
    fs::write(path, wav).expect("write valid WAV asset");
}

/// シナリオ 1:
/// 3 手順の `batch_edit` で 3 手目が失敗したとき、1〜2 手目の変更も含めて
/// `.sht` ファイル（バイト完全一致）と `open_project` / `get_timeline` / `inspect_project` が
/// バッチ実行前の状態へ完全ロールバックされ、`rolled_back: true` と失敗手順情報が返ること。
#[test]
fn scenario_batch_edit_atomic_rollback_restores_disk_and_session_state() {
    let dir = TempDirGuard::new("atomic_rollback");
    let project_path = dir.path_str("rollback_test.sht");
    let png_path = dir.path("still.png");
    write_valid_png(&png_path);
    let png_str = png_path.to_string_lossy().to_string();

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    // ベースライン作品を作成（レイヤー 1 枚 + クリップ 1 本）
    call_ok(
        &session,
        1,
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Atomic Rollback Baseline",
            "width": 1080,
            "height": 1920,
            "fps": 30
        }),
    );
    call_ok(
        &session,
        2,
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Base Layer",
            "kind": "image",
            "source_path": png_str
        }),
    );
    call_ok(
        &session,
        3,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_base",
            "name": "Base Clip",
            "source_path": png_str,
            "start_ms": 0,
            "duration_ms": 3000
        }),
    );

    let before_bytes = fs::read(&project_path).expect("read baseline .sht bytes");
    let before_inspect = call_ok(
        &session,
        4,
        "inspect_project",
        json!({ "project_path": project_path }),
    );
    let before_rev = before_inspect["revision"].as_u64().expect("baseline rev");
    assert_eq!(
        before_inspect["project"]["layers"]
            .as_array()
            .expect("layers")
            .len(),
        1
    );

    // 3 手順バッチ: Step 0 (レイヤー追加) -> Step 1 (クリップ追加) -> Step 2 (存在しないトラック "vid1" で失敗)
    let failed_resp = call_raw(
        &session,
        5,
        "batch_edit",
        json!({
            "project_path": project_path,
            "stop_on_error": true,
            "steps": [
                {
                    "label": "一時レイヤー追加",
                    "tool": "add_layer",
                    "arguments": {
                        "name": "Should Be Rolled Back",
                        "kind": "solid_fill",
                        "fill_hex": "#334155"
                    }
                },
                {
                    "label": "一時クリップ追加",
                    "tool": "add_timeline_clip",
                    "arguments": {
                        "track_id": "v1",
                        "id": "clip_temp_mutated",
                        "name": "Should Be Rolled Back Clip",
                        "source_path": png_str,
                        "start_ms": 3000,
                        "duration_ms": 2000
                    }
                },
                {
                    "label": "タイプミストラックで失敗",
                    "tool": "update_clip_transform",
                    "arguments": {
                        "track_id": "vid1",
                        "clip_id": "clip_base",
                        "opacity": 0.5
                    }
                }
            ]
        }),
    );

    assert_eq!(failed_resp["result"]["isError"], true);
    let err_text = failed_resp["result"]["content"][0]["text"]
        .as_str()
        .expect("error text");
    assert!(
        err_text.contains("rolled_back=true") && err_text.contains("step 2"),
        "error text must mention rollback and failing step index: {err_text}"
    );
    let structured = &failed_resp["result"]["structuredContent"];
    assert_eq!(structured["committed"], false);
    assert_eq!(structured["rolled_back"], true);
    assert_eq!(structured["failed_step_index"], 2);
    assert_eq!(structured["rolled_back_steps"], 2);
    assert!(
        structured["error"].as_str().unwrap_or("").contains("v1"),
        "failing step error should include fuzzy track hint 'v1': {structured}"
    );

    // 1. ディスク上の .sht がバッチ前とバイト完全一致すること
    let after_bytes = fs::read(&project_path).expect("read rolled-back .sht bytes");
    assert_eq!(
        after_bytes, before_bytes,
        "on-disk .sht must be byte-for-byte identical to pre-batch snapshot"
    );

    // 2. 同じ MCP セッションの後続 inspect_project でも変更が一切残っていないこと
    let after_inspect = call_ok(
        &session,
        6,
        "inspect_project",
        json!({ "project_path": project_path }),
    );
    assert_eq!(after_inspect["revision"], before_rev);
    assert_eq!(
        after_inspect["project"]["layers"]
            .as_array()
            .expect("layers")
            .len(),
        1
    );
    let v1_clips = after_inspect["timeline"]["tracks"]
        .as_array()
        .expect("tracks")
        .iter()
        .find(|t| t["id"] == "v1")
        .expect("v1 track")["clips"]
        .as_array()
        .expect("v1 clips");
    assert_eq!(v1_clips.len(), 1);
    assert_eq!(v1_clips[0]["id"], "clip_base");

    // 3. 新規 ShitateyaApp で open_project / get_timeline を読み直しても元の状態そのまま
    let fresh_app = ShitateyaApp::with_in_memory_presets();
    let opened = fresh_app
        .open_project_from_path(&project_path, "test:verify")
        .expect("open rolled-back .sht");
    assert_eq!(opened.document.layers.len(), 1);
    assert_eq!(u64::from(opened.document.revision), before_rev);
    let timeline = fresh_app
        .get_timeline(&opened.document.id)
        .expect("get rolled-back timeline");
    let v1 = timeline
        .tracks
        .iter()
        .find(|t| t.id == "v1")
        .expect("v1 track");
    assert_eq!(v1.clips.len(), 1);
    assert_eq!(v1.clips[0].id, "clip_base");

    // 4. 未存在の .sht を新規作成するバッチが途中で失敗した場合も中途半端なファイルが残らないこと
    let fresh_path = dir.path("never_committed.sht");
    let fresh_path_str = fresh_path.to_string_lossy().to_string();
    let create_fail = call_raw(
        &session,
        7,
        "batch_edit",
        json!({
            "project_path": fresh_path_str,
            "steps": [
                {
                    "tool": "create_project",
                    "arguments": { "name": "Temp New", "width": 640, "height": 360 }
                },
                {
                    "tool": "remove_layer",
                    "arguments": { "layer_id": "nonexistent_layer" }
                }
            ]
        }),
    );
    assert_eq!(create_fail["result"]["isError"], true);
    assert_eq!(
        create_fail["result"]["structuredContent"]["rolled_back"],
        true
    );
    assert!(
        !fresh_path.exists(),
        "aborted batch that started with create_project must remove uncommitted .sht file"
    );
}

/// シナリオ 2:
/// `preflight_project` が欠損素材・重なり字幕・トリム超過・無音/全ミュート・不可視クリップを検出し、
/// すべて修正して再実行すると `ok: true` かつ `issues: []` になること。
#[test]
fn scenario_preflight_project_detects_issues_and_clears_after_fix() {
    let dir = TempDirGuard::new("preflight");
    let project_path = dir.path_str("preflight_test.sht");
    let valid_png = dir.path("scene_ok.png");
    let valid_wav = dir.path("bgm_3sec.wav");
    let missing_file = dir.path_str("missing_footage.mp4");
    write_valid_png(&valid_png);
    write_valid_wav(&valid_wav, 3);
    let valid_png_str = valid_png.to_string_lossy().to_string();
    let valid_wav_str = valid_wav.to_string_lossy().to_string();

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    // full モードの tools/list に preflight_project が公開されていること
    let full_session = McpSession::with_exposure(
        &app,
        shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
    );
    let tools_resp = full_session
        .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
        .expect("tools/list responds");
    let tools = tools_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    assert!(
        tools.iter().any(|t| t["name"] == "preflight_project"),
        "tools/list must expose preflight_project"
    );

    call_ok(
        &session,
        2,
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Preflight Verification Project",
            "width": 1080,
            "height": 1920,
            "fps": 30
        }),
    );

    // 実素材（PNG + 3秒 WAV）をプローブ登録
    let added_assets = call_ok(
        &session,
        3,
        "add_media_assets",
        json!({
            "project_path": project_path,
            "paths": [valid_png_str, valid_wav_str]
        }),
    );
    let wav_duration_probed = added_assets["added_assets"]
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .find(|a| a["path"] == valid_wav_str)
                .and_then(|a| a["duration_ms"].as_u64())
        })
        .is_some();

    // 不備を仕込む:
    // (a) 欠損素材クリップ
    call_ok(
        &session,
        4,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_missing",
            "name": "Missing Footage",
            "source_path": missing_file,
            "start_ms": 0,
            "duration_ms": 2000
        }),
    );
    // (b) 有効な映像クリップだが不透明度 0.0 で不可視
    call_ok(
        &session,
        5,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_video_ok",
            "name": "Main Scene",
            "source_path": valid_png_str,
            "start_ms": 2000,
            "duration_ms": 3000,
            "transform": { "opacity": 0.0 }
        }),
    );
    // (c) 3秒 WAV に対して source_in=2000 + duration=3000 = 5000ms (> 3000ms) のトリム超過 + a_bgm をミュート
    call_ok(
        &session,
        6,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "id": "clip_bgm",
            "name": "BGM",
            "source_path": valid_wav_str,
            "start_ms": 0,
            "source_in_ms": 2000,
            "duration_ms": 3000
        }),
    );
    call_ok(
        &session,
        7,
        "set_track_state",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "muted": true
        }),
    );
    // (d) 重なり合う字幕キュー 2 件
    call_ok(
        &session,
        8,
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_1",
            "start_ms": 0,
            "end_ms": 2500,
            "text": "最初の字幕"
        }),
    );
    call_ok(
        &session,
        9,
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_2",
            "start_ms": 1500,
            "end_ms": 4000,
            "text": "重なる字幕"
        }),
    );

    // プリフライト点検を実行
    let broken_report = call_ok(
        &session,
        10,
        "preflight_project",
        json!({ "project_path": project_path }),
    );
    assert_eq!(broken_report["ok"], false, "report: {broken_report}");
    let issues = broken_report["issues"].as_array().expect("issues array");
    let codes: Vec<&str> = issues
        .iter()
        .filter_map(|item| item["code"].as_str())
        .collect();
    assert!(
        codes.contains(&"missing_asset"),
        "must report missing_asset, got: {codes:?}"
    );
    assert!(
        codes.contains(&"overlapping_subtitles"),
        "must report overlapping_subtitles, got: {codes:?}"
    );
    assert!(
        codes.contains(&"no_audible_audio"),
        "must report no_audible_audio, got: {codes:?}"
    );
    assert!(
        codes.contains(&"invisible_clip"),
        "must report invisible_clip, got: {codes:?}"
    );
    if is_media_binary_available(MediaBinary::Ffprobe) && wav_duration_probed {
        assert!(
            codes.contains(&"trim_exceeds_source"),
            "must report trim_exceeds_source when ffprobe probed duration_ms, got: {codes:?}"
        );
    }

    // すべての不備を修正する
    call_ok(
        &session,
        11,
        "remove_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_missing"
        }),
    );
    call_ok(
        &session,
        12,
        "update_clip_transform",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_video_ok",
            "opacity": 1.0
        }),
    );
    call_ok(
        &session,
        13,
        "trim_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "clip_id": "clip_bgm",
            "source_in_ms": 0,
            "duration_ms": 2500
        }),
    );
    call_ok(
        &session,
        14,
        "set_track_state",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "muted": false
        }),
    );
    call_ok(
        &session,
        15,
        "upsert_subtitle_cue",
        json!({
            "project_path": project_path,
            "track_id": "sub_1",
            "id": "cue_2",
            "start_ms": 2500,
            "end_ms": 4500,
            "text": "重なり解消後の字幕"
        }),
    );

    // 再点検すると問題 0 件で ok: true
    let clean_report = call_ok(
        &session,
        16,
        "preflight_project",
        json!({ "project_path": project_path }),
    );
    assert_eq!(clean_report["ok"], true, "clean report: {clean_report}");
    assert_eq!(clean_report["error_count"], 0);
    assert_eq!(clean_report["warning_count"], 0);
    assert_eq!(
        clean_report["issues"]
            .as_array()
            .expect("issues array")
            .len(),
        0
    );
    // #1402: 表示中に一瞬だけ現れる装飾と、最終コマを過ぎて初めて現れる装飾を区別。
    let point = |id: &str, time: u32, value: f64, easing: &str| {
        call_ok(
            &session,
            20,
            "upsert_clip_keyframe",
            json!({
                "project_path":project_path,"track_id":"v1","clip_id":"clip_video_ok",
                "id":id,"property":"opacity","time_ms":time,"value":value,"easing":easing
            }),
        );
    };
    call_ok(
        &session,
        23,
        "add_timeline_clip",
        json!({
            "project_path":project_path,"track_id":"v2","id":"short","name":"Short",
            "source_path":valid_png_str,"start_ms":2000,"duration_ms":100,
            "transform":{"opacity":0.0}
        }),
    );
    for (id, ms, value) in [("start", 0, 0.0), ("end", 99, 1.0)] {
        call_ok(
            &session,
            24,
            "upsert_clip_keyframe",
            json!({
                "project_path":project_path,"track_id":"v2","clip_id":"short",
                "id":id,"property":"opacity","time_ms":ms,"value":value,"easing":"hold"
            }),
        );
    }
    let invisible = || {
        let report = call_ok(
            &session,
            21,
            "preflight_project",
            json!({"project_path":project_path}),
        );
        let mut targets: Vec<_> = report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["code"] == "invisible_clip")
            .map(|item| item["target_id"].as_str().unwrap().to_owned())
            .collect();
        targets.sort();
        targets
    };
    point("off", 0, 0.0, "hold");
    point("late", 2999, 1.0, "linear");
    assert_eq!(invisible(), ["clip_video_ok", "short"]);
    call_ok(
        &session,
        22,
        "update_clip_transform",
        json!({
            "project_path":project_path,"track_id":"v1","clip_id":"clip_video_ok","opacity":0.0
        }),
    );
    point("one_frame", 400, 1.0, "hold");
    point("off_again", 432, 0.0, "hold");
    assert_eq!(
        invisible(),
        ["short"],
        "one visible frame at 2.4s is sufficient"
    );
    point("one_frame", 400, 0.0, "hold");
    assert_eq!(
        invisible(),
        ["clip_video_ok", "short"],
        "fully transparent again"
    );
    point("off", 0, 0.0, "linear");
    point("on", 150, 1.0, "linear");
    assert_eq!(invisible(), ["short"], "visible after the fade in");
}

/// シナリオ 3:
/// 12 手順の `batch_edit` を実 MCP サーバーで実行したとき、`response_mode: "compact"` の
/// JSON サイズが `"full"` の 1/5 未満に抑えられ、各手順の要点サマリーが返ること。
#[test]
fn scenario_batch_edit_compact_response_is_under_one_fifth_of_full() {
    let dir = TempDirGuard::new("compact_mode");
    let full_project = dir.path_str("full_batch.sht");
    let compact_project = dir.path_str("compact_batch.sht");
    let png_path = dir.path("frame.png");
    write_valid_png(&png_path);
    let png_str = png_path.to_string_lossy().to_string();

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    let mut steps = Vec::new();
    steps.push(json!({
        "label": "Create project",
        "tool": "create_project",
        "arguments": {
            "name": "12-Step Compact Mode Showcase",
            "width": 1080,
            "height": 1920,
            "fps": 30
        }
    }));
    for i in 0..10u32 {
        steps.push(json!({
            "label": format!("Add clip {i}"),
            "tool": "add_timeline_clip",
            "arguments": {
                "track_id": "v1",
                "id": format!("clip_{i:02}"),
                "name": format!("Scene Clip #{i:02}"),
                "source_path": png_str,
                "start_ms": i * 1000,
                "duration_ms": 1000
            }
        }));
    }
    steps.push(json!({
        "label": "Add subtitle cue",
        "tool": "upsert_subtitle_cue",
        "arguments": {
            "track_id": "sub_1",
            "id": "cue_final",
            "start_ms": 0,
            "end_ms": 2000,
            "text": "軽量モードの検証字幕"
        }
    }));
    assert_eq!(steps.len(), 12);

    let full_res = call_ok(
        &session,
        1,
        "batch_edit",
        json!({
            "project_path": full_project,
            "response_mode": "full",
            "steps": steps
        }),
    );
    let compact_res = call_ok(
        &session,
        2,
        "batch_edit",
        json!({
            "project_path": compact_project,
            "response_mode": "compact",
            "steps": steps
        }),
    );

    assert_eq!(compact_res["committed"], true);
    assert_eq!(compact_res["rolled_back"], false);
    assert_eq!(compact_res["response_mode"], "compact");
    assert_eq!(compact_res["succeeded_count"], 12);
    assert_eq!(compact_res["failed_count"], 0);

    let compact_items = compact_res["results"].as_array().expect("compact results");
    assert_eq!(compact_items.len(), 12);
    for (idx, item) in compact_items.iter().enumerate() {
        assert_eq!(item["index"], idx);
        assert_eq!(item["status"], "ok");
        assert!(
            item.get("result").is_none(),
            "compact entry must not duplicate full project JSON: {item}"
        );
        let summary = item["summary"].as_str().expect("summary string");
        assert!(
            summary.contains("rev=") && summary.contains("tracks="),
            "compact summary should carry revision and track count: {summary}"
        );
    }

    let full_bytes = serde_json::to_string(&full_res).expect("full json").len();
    let compact_bytes = serde_json::to_string(&compact_res)
        .expect("compact json")
        .len();
    assert!(
        compact_bytes * 5 < full_bytes,
        "compact payload ({compact_bytes} bytes) must be < 1/5 of full payload ({full_bytes} bytes)"
    );
}

/// シナリオ 4:
/// 存在しない track_id / clip_id / layer_id / asset_id や範囲外パラメータを指定したとき、
/// 実在する近い候補一覧や許容範囲・推奨補正値を含むエラー案内が返ること。
#[test]
fn scenario_mcp_error_hints_suggest_existing_ids_and_valid_ranges() {
    let dir = TempDirGuard::new("error_hints");
    let project_path = dir.path_str("hints_test.sht");
    let png_path = dir.path("hero.png");
    write_valid_png(&png_path);
    let png_str = png_path.to_string_lossy().to_string();

    let app = ShitateyaApp::with_in_memory_presets();
    let session = McpSession::new(&app);

    call_ok(
        &session,
        1,
        "create_project",
        json!({
            "project_path": project_path,
            "name": "Error Hints Project",
            "width": 1080,
            "height": 1920,
            "fps": 30
        }),
    );
    let asset_res = call_ok(
        &session,
        2,
        "add_media_assets",
        json!({
            "project_path": project_path,
            "paths": [png_str]
        }),
    );
    let real_asset_id = asset_res["added_assets"][0]["id"]
        .as_str()
        .expect("real asset id")
        .to_string();

    let layer_res = call_ok(
        &session,
        3,
        "add_layer",
        json!({
            "project_path": project_path,
            "name": "Hero Layer",
            "kind": "image",
            "source_path": png_str
        }),
    );
    let real_layer_id = layer_res["added_layer_id"]
        .as_str()
        .expect("real layer id")
        .to_string();

    call_ok(
        &session,
        4,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "id": "clip_intro",
            "name": "Intro",
            "source_path": png_str,
            "start_ms": 0,
            "duration_ms": 3000
        }),
    );

    // 1. Typoed track_id ("vid1") -> suggests "v1"
    let bad_track = call_raw(
        &session,
        5,
        "set_track_state",
        json!({
            "project_path": project_path,
            "track_id": "vid1",
            "muted": true
        }),
    );
    assert_eq!(bad_track["result"]["isError"], true);
    let track_msg = bad_track["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        track_msg.contains("vid1") && track_msg.contains("v1"),
        "typoed track_id must suggest 'v1': {track_msg}"
    );

    // 2. Typoed clip_id ("clip_intor") -> suggests "clip_intro"
    let bad_clip = call_raw(
        &session,
        6,
        "update_clip_transform",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_intor",
            "opacity": 0.8
        }),
    );
    assert_eq!(bad_clip["result"]["isError"], true);
    let clip_msg = bad_clip["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        clip_msg.contains("clip_intor") && clip_msg.contains("clip_intro"),
        "typoed clip_id must suggest 'clip_intro': {clip_msg}"
    );

    // 3. Typoed layer_id -> suggests real_layer_id
    let typo_layer_id = format!("{real_layer_id}x");
    let bad_layer = call_raw(
        &session,
        7,
        "update_layer",
        json!({
            "project_path": project_path,
            "layer_id": typo_layer_id,
            "opacity": 0.5
        }),
    );
    assert_eq!(bad_layer["result"]["isError"], true);
    let layer_msg = bad_layer["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        layer_msg.contains(&real_layer_id),
        "typoed layer_id must suggest '{real_layer_id}': {layer_msg}"
    );

    // 4. Typoed asset_id -> suggests real_asset_id
    let typo_asset_id = format!("{real_asset_id}x");
    let bad_asset = call_raw(
        &session,
        8,
        "remove_media_asset",
        json!({
            "project_path": project_path,
            "asset_id": typo_asset_id
        }),
    );
    assert_eq!(bad_asset["result"]["isError"], true);
    let asset_msg = bad_asset["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        asset_msg.contains(&real_asset_id),
        "typoed asset_id must suggest '{real_asset_id}': {asset_msg}"
    );

    // 5. Out-of-range numeric arguments -> include accepted [min, max] range and recommended value
    let bad_opacity = call_raw(
        &session,
        9,
        "update_clip_transform",
        json!({
            "project_path": project_path,
            "track_id": "v1",
            "clip_id": "clip_intro",
            "opacity": 1.5
        }),
    );
    assert_eq!(bad_opacity["result"]["isError"], true);
    let opacity_msg = bad_opacity["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        opacity_msg.contains("opacity") && opacity_msg.contains("[0, 1]"),
        "out-of-range opacity must report valid range [0, 1]: {opacity_msg}"
    );

    let bad_gain = call_raw(
        &session,
        10,
        "set_track_state",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "volume_db": 42.0
        }),
    );
    assert_eq!(bad_gain["result"]["isError"], true);
    let gain_msg = bad_gain["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        gain_msg.contains("volume_db") && gain_msg.contains("[-60, 24] dB"),
        "out-of-range volume_db must report valid range [-60, 24] dB: {gain_msg}"
    );
}
