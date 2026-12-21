use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{json, Value};
use shitateya_core::features::agent_bridge::adapters::LocalAssetExistenceAdapter;
use shitateya_core::features::agent_bridge::application::flows::{
    run_preflight_check, McpDispatchFlow,
};
use shitateya_core::features::agent_bridge::application::ports::{
    AssetExistencePort, McpToolExecutorPort,
};
use shitateya_core::features::agent_bridge::domain::{
    execute_atomic_batch, format_missing_id_hint, format_out_of_range_hint, suggest_candidates,
    AgentBridgeError, PreflightClip, PreflightIssueCode, PreflightLayer, PreflightMediaAsset,
    PreflightProject, PreflightSeverity, PreflightSubtitleCue, PreflightTrack, PreflightTrackKind,
};

#[derive(Debug, Clone, PartialEq)]
enum DemoEditOp {
    RenameProject(String),
    AddClip {
        track_id: String,
        clip: PreflightClip,
    },
    SetOpacity {
        clip_id: String,
        opacity: f64,
    },
}

fn build_baseline_project(video_path: &str, audio_path: &str) -> PreflightProject {
    PreflightProject {
        id: "proj_reel_01".to_string(),
        name: "Spring Vlog Draft".to_string(),
        canvas_width: 1080,
        canvas_height: 1920,
        media_pool: vec![
            PreflightMediaAsset {
                id: "asset_v1".to_string(),
                name: "intro.mp4".to_string(),
                path: video_path.to_string(),
                duration_ms: Some(10_000),
            },
            PreflightMediaAsset {
                id: "asset_a1".to_string(),
                name: "bgm.wav".to_string(),
                path: audio_path.to_string(),
                duration_ms: Some(30_000),
            },
        ],
        layers: Vec::new(),
        tracks: vec![
            PreflightTrack {
                id: "v1".to_string(),
                name: "Main Video".to_string(),
                kind: PreflightTrackKind::Video,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: vec![PreflightClip::new(
                    "clip_intro",
                    "Intro Scene",
                    video_path,
                    0,
                    5_000,
                )],
                subtitle_cues: Vec::new(),
            },
            PreflightTrack {
                id: "a1".to_string(),
                name: "BGM Track".to_string(),
                kind: PreflightTrackKind::AudioBgm,
                muted: false,
                solo: false,
                visible: true,
                volume_db: -6.0,
                clips: vec![PreflightClip::new(
                    "clip_bgm", "Main BGM", audio_path, 0, 10_000,
                )],
                subtitle_cues: Vec::new(),
            },
            PreflightTrack {
                id: "sub1".to_string(),
                name: "Japanese Subtitles".to_string(),
                kind: PreflightTrackKind::Subtitle,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: Vec::new(),
                subtitle_cues: vec![PreflightSubtitleCue {
                    id: "cue_1".to_string(),
                    start_ms: 0,
                    end_ms: 2_500,
                    text: "こんにちは、春の新作紹介です".to_string(),
                    font_check: None,
                }],
            },
        ],
    }
}

fn apply_demo_edit(
    project: &mut PreflightProject,
    op: &DemoEditOp,
) -> Result<String, AgentBridgeError> {
    match op {
        DemoEditOp::RenameProject(new_name) => {
            if new_name.trim().is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "Project name must not be empty".to_string(),
                ));
            }
            project.name = new_name.clone();
            Ok(format!("renamed:{new_name}"))
        }
        DemoEditOp::AddClip { track_id, clip } => {
            if let Some(track) = project.tracks.iter_mut().find(|t| t.id == *track_id) {
                track.clips.push(clip.clone());
                return Ok(format!("added:{}", clip.id));
            }
            let track_ids: Vec<&str> = project.tracks.iter().map(|t| t.id.as_str()).collect();
            Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "トラック",
                track_id,
                &track_ids,
                3,
            )))
        }
        DemoEditOp::SetOpacity { clip_id, opacity } => {
            if !opacity.is_finite() || !(0.0..=1.0).contains(opacity) {
                return Err(AgentBridgeError::InvalidRequest(format_out_of_range_hint(
                    "opacity", *opacity, 0.0, 1.0, None,
                )));
            }
            let all_clip_ids: Vec<String> = project
                .tracks
                .iter()
                .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
                .collect();
            for track in &mut project.tracks {
                if let Some(clip) = track.clips.iter_mut().find(|c| c.id == *clip_id) {
                    clip.opacity = *opacity;
                    return Ok(format!("opacity:{clip_id}={opacity}"));
                }
            }
            Err(AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "クリップ",
                clip_id,
                &all_clip_ids,
                3,
            )))
        }
    }
}

/// シナリオ 1:
/// 複数手順の一括編集で 3 手目が失敗した場合、1〜2 手目の変更も含めて開始前の状態へ
/// 完全ロールバックされ、修正後に再実行すれば全手順が原子的に確定すること。
#[test]
fn scenario_atomic_batch_rolls_back_completely_on_third_step_failure() {
    let initial = build_baseline_project("/tmp/intro.mp4", "/tmp/bgm.wav");
    let mut project = initial.clone();

    let failing_steps = vec![
        DemoEditOp::RenameProject("Partially Mutated Title".to_string()),
        DemoEditOp::AddClip {
            track_id: "v1".to_string(),
            clip: PreflightClip::new("clip_cut2", "Cut 2", "/tmp/intro.mp4", 5_000, 3_000),
        },
        // 3rd step (0-based index 2) fails because track "vid1" does not exist
        DemoEditOp::AddClip {
            track_id: "vid1".to_string(),
            clip: PreflightClip::new("clip_cut3", "Cut 3", "/tmp/intro.mp4", 8_000, 2_000),
        },
        DemoEditOp::SetOpacity {
            clip_id: "clip_intro".to_string(),
            opacity: 0.8,
        },
    ];

    let failed_outcome = execute_atomic_batch(&mut project, &failing_steps, |state, _idx, step| {
        apply_demo_edit(state, step)
    });

    assert!(!failed_outcome.committed);
    assert_eq!(failed_outcome.total_steps, 4);
    assert!(failed_outcome.completed_steps.is_empty());

    let failure = failed_outcome
        .failure
        .expect("failure details must be present");
    assert_eq!(failure.failed_step_index, 2);
    assert_eq!(failure.rolled_back_steps, 2);
    assert!(failure.rolled_back);
    assert!(failure.error.to_string().contains("vid1"));
    assert!(failure.error.to_string().contains("v1"));

    // State must be byte-for-byte identical to the pre-batch snapshot
    assert_eq!(
        project, initial,
        "1st and 2nd step mutations must be completely rolled back"
    );
    assert_eq!(project.name, "Spring Vlog Draft");
    assert_eq!(project.tracks[0].clips.len(), 1);

    // After correcting step 3 to existing track "v1", all steps commit atomically
    let fixed_steps = vec![
        DemoEditOp::RenameProject("Final Spring Vlog".to_string()),
        DemoEditOp::AddClip {
            track_id: "v1".to_string(),
            clip: PreflightClip::new("clip_cut2", "Cut 2", "/tmp/intro.mp4", 5_000, 3_000),
        },
        DemoEditOp::AddClip {
            track_id: "v1".to_string(),
            clip: PreflightClip::new("clip_cut3", "Cut 3", "/tmp/intro.mp4", 8_000, 2_000),
        },
        DemoEditOp::SetOpacity {
            clip_id: "clip_intro".to_string(),
            opacity: 0.85,
        },
    ];

    let committed_outcome =
        execute_atomic_batch(&mut project, &fixed_steps, |state, _idx, step| {
            apply_demo_edit(state, step)
        });
    assert!(committed_outcome.committed);
    assert!(committed_outcome.failure.is_none());
    assert_eq!(committed_outcome.completed_steps.len(), 4);
    assert_eq!(project.name, "Final Spring Vlog");
    assert_eq!(project.tracks[0].clips.len(), 3);
    assert!((project.tracks[0].clips[0].opacity - 0.85).abs() < 1e-9);
}

struct CountingAssetChecker {
    inner: LocalAssetExistenceAdapter,
    calls: AtomicUsize,
}

impl CountingAssetChecker {
    fn new() -> Self {
        Self {
            inner: LocalAssetExistenceAdapter,
            calls: AtomicUsize::new(0),
        }
    }

    fn call_count(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl AssetExistencePort for CountingAssetChecker {
    fn asset_exists(&self, path: &str) -> bool {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.inner.asset_exists(path)
    }
}

/// シナリオ 2:
/// 欠損素材・範囲外トリム・不正時間範囲・重なり字幕・無音・画面外/不透明度0クリップを
/// 含む作品を書き出し前プリフライト点検すると全不備が的確に列挙され、
/// すべて修正した後の正常作品では `ok == true` かつ問題 0 件になること。
#[test]
fn scenario_preflight_detects_all_broken_issues_and_clears_after_fix() {
    let temp_dir = std::env::temp_dir().join(format!(
        "shitateya_preflight_scenario_{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&temp_dir);
    fs::create_dir_all(&temp_dir).expect("create temp test dir");

    let valid_video = temp_dir.join("scene_ok.mp4");
    let valid_audio = temp_dir.join("bgm_ok.wav");
    let valid_cover = temp_dir.join("cover_ok.png");
    let missing_file = temp_dir.join("missing_footage.mp4");

    fs::write(&valid_video, b"fake mp4 bytes").expect("write video stub");
    fs::write(&valid_audio, b"fake wav bytes").expect("write audio stub");
    fs::write(&valid_cover, b"fake png bytes").expect("write cover stub");

    let valid_video_str = valid_video.to_string_lossy().to_string();
    let valid_audio_str = valid_audio.to_string_lossy().to_string();
    let valid_cover_str = valid_cover.to_string_lossy().to_string();
    let missing_file_str = missing_file.to_string_lossy().to_string();

    let mut trim_overflow_clip =
        PreflightClip::new("clip_over_trim", "Too Long Cut", &valid_video_str, 0, 8_000);
    trim_overflow_clip.source_in_ms = 4_000; // 4000 + 8000 = 12000 > 10000ms source duration

    let zero_duration_clip =
        PreflightClip::new("clip_zero_dur", "Zero Duration", &valid_video_str, 8_000, 0);

    let mut offscreen_clip = PreflightClip::new(
        "clip_offscreen",
        "Offscreen PiP",
        &valid_video_str,
        0,
        2_000,
    );
    offscreen_clip.zoom = 0.5;
    offscreen_clip.pan_x = 1.2; // >= 0.5 * (1 + 0.5) = 0.75 -> completely off-canvas

    let mut transparent_clip = PreflightClip::new(
        "clip_transparent",
        "Invisible Overlay",
        &valid_video_str,
        2_000,
        2_000,
    );
    transparent_clip.opacity = 0.0;

    let broken_project = PreflightProject {
        id: "proj_broken".to_string(),
        name: "Broken Export Candidate".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool: vec![
            PreflightMediaAsset {
                id: "asset_ok_video".to_string(),
                name: "scene_ok.mp4".to_string(),
                path: valid_video_str.clone(),
                duration_ms: Some(10_000),
            },
            PreflightMediaAsset {
                id: "asset_missing".to_string(),
                name: "missing_footage.mp4".to_string(),
                path: missing_file_str.clone(),
                duration_ms: Some(5_000),
            },
        ],
        layers: vec![PreflightLayer {
            id: "layer_missing_bg".to_string(),
            name: "Missing Cover".to_string(),
            visible: true,
            opacity: 1.0,
            source_path: Some(missing_file_str.clone()),
            font_check: None,
        }],
        tracks: vec![
            PreflightTrack {
                id: "v1".to_string(),
                name: "Main Video".to_string(),
                kind: PreflightTrackKind::Video,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: vec![
                    trim_overflow_clip,
                    zero_duration_clip,
                    PreflightClip::new(
                        "clip_missing_src",
                        "Missing Footage Clip",
                        &missing_file_str,
                        9_000,
                        2_000,
                    ),
                ],
                subtitle_cues: Vec::new(),
            },
            PreflightTrack {
                id: "v2".to_string(),
                name: "Overlay Video".to_string(),
                kind: PreflightTrackKind::Video,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: vec![offscreen_clip, transparent_clip],
                subtitle_cues: Vec::new(),
            },
            PreflightTrack {
                id: "a1".to_string(),
                name: "Muted BGM".to_string(),
                kind: PreflightTrackKind::AudioBgm,
                muted: true,
                solo: false,
                visible: true,
                volume_db: -6.0,
                clips: vec![PreflightClip::new(
                    "clip_bgm_muted",
                    "BGM",
                    &valid_audio_str,
                    0,
                    10_000,
                )],
                subtitle_cues: Vec::new(),
            },
            PreflightTrack {
                id: "sub1".to_string(),
                name: "Subtitles".to_string(),
                kind: PreflightTrackKind::Subtitle,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: Vec::new(),
                subtitle_cues: vec![
                    PreflightSubtitleCue {
                        id: "cue_a".to_string(),
                        start_ms: 0,
                        end_ms: 3_000,
                        text: "最初の字幕".to_string(),
                        font_check: None,
                    },
                    PreflightSubtitleCue {
                        id: "cue_b".to_string(),
                        start_ms: 2_000, // overlaps cue_a (2000 < 3000)
                        end_ms: 4_500,
                        text: "重なる字幕".to_string(),
                        font_check: None,
                    },
                    PreflightSubtitleCue {
                        id: "cue_bad_range".to_string(),
                        start_ms: 5_000,
                        end_ms: 4_000, // invalid end <= start
                        text: "逆転した字幕".to_string(),
                        font_check: None,
                    },
                ],
            },
        ],
    };

    let checker = CountingAssetChecker::new();
    let report = run_preflight_check(&broken_project, &checker);

    assert!(!report.ok, "errors must mark preflight report ok == false");
    assert!(report.error_count >= 5);
    assert!(report.warning_count >= 4);

    assert!(report.has_code(PreflightIssueCode::MissingAsset));
    assert!(report.has_code(PreflightIssueCode::TrimExceedsSource));
    assert!(report.has_code(PreflightIssueCode::InvalidTimeRange));
    assert!(report.has_code(PreflightIssueCode::OverlappingSubtitles));
    assert!(report.has_code(PreflightIssueCode::NoAudibleAudio));
    assert!(report.has_code(PreflightIssueCode::InvisibleClip));

    // Verify severity classification and non-empty Japanese guidance on every issue
    for issue in &report.issues {
        assert!(!issue.target_id.is_empty());
        assert!(!issue.message_ja.trim().is_empty());
        assert!(!issue.suggestion_ja.trim().is_empty());
        match issue.code {
            PreflightIssueCode::MissingAsset
            | PreflightIssueCode::TrimExceedsSource
            | PreflightIssueCode::InvalidTimeRange => {
                assert_eq!(issue.severity, PreflightSeverity::Error);
            }
            PreflightIssueCode::OverlappingSubtitles
            | PreflightIssueCode::NoAudibleAudio
            | PreflightIssueCode::InvisibleClip
            | PreflightIssueCode::FontFallback
            | PreflightIssueCode::MissingGlyphs => {
                assert_eq!(issue.severity, PreflightSeverity::Warning);
            }
        }
    }

    // Deduplication cache in run_preflight_check should probe each unique file path once
    // (valid_video, missing_file, valid_audio = 3 unique paths across 8 references)
    assert_eq!(
        checker.call_count(),
        3,
        "run_preflight_check must deduplicate repeated filesystem probes per unique path"
    );

    // Fix every issue and verify clean preflight report (ok == true, 0 issues)
    let mut fixed_project = build_baseline_project(&valid_video_str, &valid_audio_str);
    fixed_project.layers.push(PreflightLayer {
        id: "layer_cover".to_string(),
        name: "Cover".to_string(),
        visible: true,
        opacity: 1.0,
        source_path: Some(valid_cover_str),
        font_check: None,
    });
    fixed_project.tracks[2]
        .subtitle_cues
        .push(PreflightSubtitleCue {
            id: "cue_2".to_string(),
            start_ms: 2_500, // touching boundary 2500 == 2500 is NOT an overlap
            end_ms: 5_000,
            text: "次の字幕".to_string(),
            font_check: None,
        });

    let clean_report = run_preflight_check(&fixed_project, &LocalAssetExistenceAdapter);
    assert!(clean_report.ok);
    assert!(clean_report.is_clean());
    assert_eq!(clean_report.error_count, 0);
    assert_eq!(clean_report.warning_count, 0);
    assert!(clean_report.issues.is_empty());

    let _ = fs::remove_dir_all(&temp_dir);
}

/// Realistic verbose MCP executor returning full project snapshot JSON on every step
/// to simulate long multi-step AI editing sessions.
struct HeavyPayloadBatchExecutor {
    revision: AtomicUsize,
}

impl HeavyPayloadBatchExecutor {
    fn new() -> Self {
        Self {
            revision: AtomicUsize::new(1),
        }
    }
}

impl McpToolExecutorPort for HeavyPayloadBatchExecutor {
    fn execute_tool(&self, _tool_name: &str, args: &Value) -> Result<Value, AgentBridgeError> {
        let rev = self.revision.fetch_add(1, Ordering::SeqCst) + 1;
        let waveform_peaks: Vec<f64> = (0..128).map(|i| ((i % 10) as f64) / 10.0).collect();
        let layers: Vec<Value> = (0..6)
            .map(|i| {
                json!({
                    "id": format!("layer_{i}"),
                    "name": format!("Photo Retouch Layer #{i}"),
                    "kind": "image",
                    "visible": true,
                    "opacity": 1.0,
                    "blend_mode": "normal",
                    "source_path": format!("/assets/project/layer_{i}.png"),
                    "transform": {
                        "offset_x": 0.0,
                        "offset_y": 0.0,
                        "scale_x": 1.0,
                        "scale_y": 1.0,
                        "rotation_deg": 0.0
                    }
                })
            })
            .collect();

        Ok(json!({
            "project_path": args["project_path"].as_str().unwrap_or("/tmp/heavy.sht"),
            "project_id": "proj_heavy_20",
            "revision": rev,
            "layer_count": layers.len(),
            "total_duration_ms": rev * 1_500,
            "document": {
                "id": "proj_heavy_20",
                "name": "Heavy 20-Step Commercial",
                "revision": rev,
                "canvas": { "width": 1920, "height": 1080, "fps": 30, "background_hex": "#18191c" },
                "layers": layers,
                "media_pool": [
                    {
                        "id": "asset_bgm",
                        "name": "soundtrack.wav",
                        "path": "/assets/soundtrack.wav",
                        "waveform_peaks": waveform_peaks
                    }
                ]
            },
            "timeline": {
                "tracks": [
                    { "id": "v1", "name": "Video 1", "kind": "video", "clips": [] },
                    { "id": "a1", "name": "BGM", "kind": "audio_bgm", "clips": [] },
                    { "id": "sub1", "name": "Subtitles", "kind": "subtitle", "clips": [] }
                ]
            }
        }))
    }
}

/// シナリオ 3:
/// `Compact` 応答モードで 20 手順を連続編集しても、応答 JSON サイズが
/// フル応答の 1/5 未満に抑えられ、かつ各手順の要点サマリーが欠落なく返ること。
#[test]
fn scenario_compact_batch_response_stays_under_one_fifth_of_full_over_20_steps() {
    let steps: Vec<Value> = (0..20)
        .map(|idx| {
            json!({
                "label": format!("Clip step {}", idx + 1),
                "tool": "add_timeline_clip",
                "arguments": {
                    "track_id": "v1",
                    "id": format!("clip_{idx:02}"),
                    "name": format!("Scene {idx:02}"),
                    "source_path": format!("/tmp/scene_{idx:02}.mp4"),
                    "start_ms": idx * 1500,
                    "duration_ms": 1500
                }
            })
        })
        .collect();

    let full_executor = HeavyPayloadBatchExecutor::new();
    let full_flow = McpDispatchFlow::new("shitateya", "0.0.8", &full_executor);
    let full_req = json!({
        "jsonrpc": "2.0",
        "id": 101,
        "method": "tools/call",
        "params": {
            "name": "batch_edit",
            "arguments": {
                "project_path": "/tmp/heavy_20.sht",
                "response_mode": "full",
                "steps": steps
            }
        }
    })
    .to_string();
    let full_resp = full_flow
        .handle_json_line(&full_req)
        .expect("full batch_edit responds");
    assert_eq!(full_resp["result"]["isError"], false);

    let compact_executor = HeavyPayloadBatchExecutor::new();
    let compact_flow = McpDispatchFlow::new("shitateya", "0.0.8", &compact_executor);
    let compact_req = json!({
        "jsonrpc": "2.0",
        "id": 102,
        "method": "tools/call",
        "params": {
            "name": "batch_edit",
            "arguments": {
                "project_path": "/tmp/heavy_20.sht",
                "response_mode": "compact",
                "steps": steps
            }
        }
    })
    .to_string();
    let compact_resp = compact_flow
        .handle_json_line(&compact_req)
        .expect("compact batch_edit responds");
    assert_eq!(compact_resp["result"]["isError"], false);

    let full_structured = &full_resp["result"]["structuredContent"];
    let compact_structured = &compact_resp["result"]["structuredContent"];

    assert_eq!(compact_structured["response_mode"], "compact");
    assert_eq!(compact_structured["executed_count"], 20);
    assert_eq!(compact_structured["succeeded_count"], 20);
    assert_eq!(compact_structured["failed_count"], 0);

    let compact_results = compact_structured["results"]
        .as_array()
        .expect("compact results array");
    assert_eq!(compact_results.len(), 20);
    for (idx, item) in compact_results.iter().enumerate() {
        assert_eq!(item["index"], idx);
        assert_eq!(item["status"], "ok");
        assert!(
            item.get("result").is_none(),
            "compact mode must not embed raw full project payload"
        );
        let summary = item["summary"].as_str().expect("summary string");
        assert!(summary.contains("rev="));
        assert!(summary.contains("layers=6"));
        assert!(summary.contains("duration_ms="));
    }

    let full_bytes = serde_json::to_string(full_structured)
        .expect("serialize full")
        .len();
    let compact_bytes = serde_json::to_string(compact_structured)
        .expect("serialize compact")
        .len();

    assert!(
        compact_bytes * 5 < full_bytes,
        "compact JSON ({compact_bytes} bytes) must be strictly less than 1/5 of full JSON ({full_bytes} bytes)"
    );
}

/// シナリオ 4:
/// 存在しないトラック名 `"vid1"` やタイプミスしたクリップ名、許容範囲外のパラメータ値を
/// 指定して失敗したとき、近い実在候補や許容範囲・推奨補正値がエラー案内に含まれること。
#[test]
fn scenario_error_hints_suggest_close_track_clip_candidates_and_valid_ranges() {
    let tracks = ["v1", "v2", "a1", "a2", "sub1"];
    let track_suggestions = suggest_candidates("vid1", &tracks, 3);
    assert_eq!(
        track_suggestions.first().map(String::as_str),
        Some("v1"),
        "\"vid1\" must suggest \"v1\" as top candidate, got {track_suggestions:?}"
    );

    let track_hint = format_missing_id_hint("トラック", "vid1", &tracks, 3);
    assert!(track_hint.contains("vid1"));
    assert!(track_hint.contains("v1"));
    assert!(track_hint.contains("sub1"));

    let clips = ["clip_intro", "clip_outro", "clip_interview_01", "bgm_main"];
    let clip_suggestions = suggest_candidates("clip_intor", &clips, 3);
    assert_eq!(
        clip_suggestions.first().map(String::as_str),
        Some("clip_intro"),
        "misspelled clip name must suggest \"clip_intro\", got {clip_suggestions:?}"
    );

    let clip_hint = format_missing_id_hint("クリップ", "clip_intor", &clips, 3);
    assert!(clip_hint.contains("clip_intor"));
    assert!(clip_hint.contains("clip_intro"));

    // Completely unrelated typo still lists currently selectable IDs so the agent never guesses blindly
    let fallback_hint = format_missing_id_hint("トラック", "totally_unknown_xyz", &tracks, 3);
    assert!(fallback_hint.contains("v1"));
    assert!(fallback_hint.contains("a1"));

    // Out-of-range numeric parameter hint includes accepted range, unit, and clamped valid value
    let gain_hint = format_out_of_range_hint("volume_db", 42.0, -60.0, 24.0, Some("dB"));
    assert!(gain_hint.contains("volume_db"));
    assert!(gain_hint.contains("42 dB"));
    assert!(gain_hint.contains("[-60, 24] dB"));
    assert!(gain_hint.contains("24 dB"));

    let opacity_hint = format_out_of_range_hint("opacity", -0.25, 0.0, 1.0, None);
    assert!(opacity_hint.contains("opacity"));
    assert!(opacity_hint.contains("-0.25"));
    assert!(opacity_hint.contains("[0, 1]"));
    assert!(opacity_hint.contains("0"));

    // Non-finite numeric input is also guided safely
    let nan_hint = format_out_of_range_hint("zoom", f64::NAN, 0.1, 10.0, None);
    assert!(nan_hint.contains("zoom"));
    assert!(nan_hint.contains("[0.1, 10]"));
}
