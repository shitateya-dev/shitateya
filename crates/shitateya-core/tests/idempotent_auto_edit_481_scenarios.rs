//! 利用者シナリオ: 自動編集のやり直し重複防止・手直し保護・一括取り消し（Issue #481）。
//!
//! 同名 2 場面の誤編集防止、再実行時の完全無増加（冪等性）、同一キー異内容の誤スキップ防止、
//! 途中失敗時の原子的ロールバック、人手先行修正＆後発手直しの競合停止保護、
//! 一括取り消しによる完全復帰・二重取り消し防止、別作品同名設定への非波及、
//! `.sht` 保存再読込＆確認 PNG vs 実 FFmpeg MP4 一致、MCP 3 ツール登録をすべて検証する。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use image::{ImageFormat, Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::domain::default_mcp_tools;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::idempotent_tx::{
    compute_clip_state_hash, EditTransactionStatus, EditTransactionStep,
    ExecuteIdempotentTransactionRequest,
};
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipSceneSettingRefs, ClipTransform,
    EncoderSpeed, ExportQuality, TimelineClip, VideoEncodingSettings, VideoExportSpec,
};
use shitateya_core::media_binaries::{resolve_media_binary, MediaBinary};

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

const W: u32 = 320;
const H: u32 = 180;
const FPS: u32 = 8;

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_idempotent_481_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        fs::create_dir_all(&root).expect("create temp dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_solid_png(path: &Path, rgb: [u8; 3]) {
    let img = RgbaImage::from_pixel(W, H, Rgba([rgb[0], rgb[1], rgb[2], 255]));
    img.save(path).expect("save solid png");
}

fn make_clip(id: &str, name: &str, src: &Path, start_ms: u32, dur_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: src.to_string_lossy().to_string(),
        start_ms,
        duration_ms: dur_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn make_project_with_two_same_named_scenes(dir: &TempDir) -> (ShitateyaApp, String, PathBuf) {
    let png_a = dir.path("scene_a.png");
    let png_b = dir.path("scene_b.png");
    write_solid_png(&png_a, [48, 120, 210]);
    write_solid_png(&png_b, [200, 96, 68]);

    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            "蒼海戦記".to_string(),
            CanvasSpec {
                width: W,
                height: H,
                fps: FPS,
                background_hex: "#141820".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = snap.document.id;

    // 同名の 2 場面（それぞれ不変のクリップ ID を持つ）
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("scene_intro_a", "導入シーン", &png_a, 0, 500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add scene A");
    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("scene_intro_b", "導入シーン", &png_b, 500, 500),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add scene B");
    (app, pid, png_a)
}

fn decode_png_rgba(bytes: &[u8]) -> RgbaImage {
    image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .expect("decode png")
        .to_rgba8()
}

fn extract_mp4_frame_rgba(mp4_path: &Path, frame_index: u64) -> RgbaImage {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).expect("ffmpeg available");
    let out = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            mp4_path.to_str().expect("utf8 mp4 path"),
            "-vf",
            &format!("select=eq(n\\,{frame_index})"),
            "-vframes",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .expect("extract mp4 frame");
    assert!(out.status.success() && !out.stdout.is_empty());
    decode_png_rgba(&out.stdout)
}

fn compute_mae(a: &RgbaImage, b: &RgbaImage) -> f64 {
    let mut sum = 0.0_f64;
    let mut cnt = 0_u64;
    for (pa, pb) in a.pixels().zip(b.pixels()) {
        for ch in 0..3 {
            sum += (f64::from(pa[ch]) - f64::from(pb[ch])).abs();
            cnt += 1;
        }
    }
    sum / (cnt.max(1) as f64)
}

#[test]
fn issue_481_disambiguation_idempotency_rollback_conflicts_and_cross_project_guard() {
    let dir = TempDir::new("core");
    let (app, pid, extra_png) = make_project_with_two_same_named_scenes(&dir);
    let initial_seq = app.get_timeline(&pid).expect("initial tl");
    let initial_hash_a = compute_clip_state_hash(&initial_seq, "scene_intro_a").expect("hash a");
    let initial_hash_b = compute_clip_state_hash(&initial_seq, "scene_intro_b").expect("hash b");

    // 1. 同名 2 場面の名前だけによる曖昧指定は拒否（どちらも変更しない）
    let ambiguous = app.execute_idempotent_transaction(
        &pid,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_ambig".to_string()),
            expected_project_id: Some(pid.clone()),
            label: "曖昧テスト".to_string(),
            source_label: "MCP".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: None,
                target_name_hint: Some("導入シーン".to_string()),
                new_name: "誤変更".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    );
    assert!(ambiguous.is_err(), "ambiguous same-name target must fail");

    // 2. 別作品 ID ガード: 同名の別作品への誤反映をブロック
    let cross_proj = app.execute_idempotent_transaction(
        &pid,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_cross".to_string()),
            expected_project_id: Some("other_project_same_name".to_string()),
            label: "別作品ガード".to_string(),
            source_label: "MCP".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("scene_intro_a".to_string()),
                target_name_hint: None,
                new_name: "混入禁止".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    );
    assert!(cross_proj.is_err(), "cross-project edit must be blocked");

    // 3. 途中失敗時の原子的ロールバック（1 ステップ目が成功しても 2 ステップ目失敗で全巻き戻し）
    let partial_fail = app.execute_idempotent_transaction(
        &pid,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_atomic".to_string()),
            expected_project_id: Some(pid.clone()),
            label: "原子ロールバック".to_string(),
            source_label: "MCP".to_string(),
            steps: vec![
                EditTransactionStep::RenameClip {
                    target_clip_id: Some("scene_intro_a".to_string()),
                    target_name_hint: None,
                    new_name: "途中名".to_string(),
                },
                EditTransactionStep::RenameClip {
                    target_clip_id: Some("missing_clip_xyz".to_string()),
                    target_name_hint: None,
                    new_name: "失敗".to_string(),
                },
            ],
            expected_target_hashes: BTreeMap::new(),
        },
    );
    assert!(partial_fail.is_err());
    let after_fail = app.get_timeline(&pid).expect("after fail");
    assert_eq!(
        compute_clip_state_hash(&after_fail, "scene_intro_a"),
        Some(initial_hash_a.clone())
    );
    assert!(after_fail.edit_transactions.is_empty());

    // 4. 一意識別子で A のみ複数ステップ変更（B は完全不変） + 同じ依頼の再送重複防止
    let tx_req = ExecuteIdempotentTransactionRequest {
        idempotency_key: Some("k_prep_ep1_a".to_string()),
        expected_project_id: Some(pid.clone()),
        label: "導入シーン A の下準備".to_string(),
        source_label: "MCP".to_string(),
        steps: vec![
            EditTransactionStep::RenameClip {
                target_clip_id: Some("scene_intro_a".to_string()),
                target_name_hint: None,
                new_name: "導入シーン（第1話・整備済）".to_string(),
            },
            EditTransactionStep::UpdateClipSceneSettings {
                target_clip_id: Some("scene_intro_a".to_string()),
                target_name_hint: None,
                expected_project_id: Some(pid.clone()),
                scene_settings: ClipSceneSettingRefs {
                    character_ids: vec!["aoi".to_string()],
                    location_id: Some("harbor".to_string()),
                    costume_id: Some("winter_uniform".to_string()),
                    setting_version: Some("v1".to_string()),
                    costume_override: None,
                },
            },
            EditTransactionStep::EnsureClipOnTrack {
                track_id: "v2".to_string(),
                clip: make_clip("overlay_logo", "ロゴ重ね", &extra_png, 0, 250),
            },
        ],
        expected_target_hashes: BTreeMap::from([("scene_intro_a".to_string(), initial_hash_a)]),
    };
    let first = app
        .execute_idempotent_transaction(&pid, tx_req.clone())
        .expect("first tx");
    assert!(first.applied);
    assert!(!first.deduplicated);
    assert_eq!(first.record.status, EditTransactionStatus::Applied);
    assert_eq!(first.record.step_count, 3);

    // B は一切変更されていないこと
    let after_first = app.get_timeline(&pid).expect("after first");
    assert_eq!(
        compute_clip_state_hash(&after_first, "scene_intro_b"),
        Some(initial_hash_b)
    );
    assert_eq!(after_first.tracks[1].clips.len(), 1);

    // 同じ依頼を 2 回続けて実行 -> 重複ゼロ（クリップ・素材・履歴すべて無増加）
    let retry = app
        .execute_idempotent_transaction(&pid, tx_req)
        .expect("retry tx");
    assert!(retry.deduplicated);
    assert!(!retry.applied);
    assert_eq!(retry.record.tx_id, first.record.tx_id);
    let after_retry = app.get_timeline(&pid).expect("after retry");
    assert_eq!(after_retry.tracks[1].clips.len(), 1);
    assert_eq!(after_retry.edit_transactions.len(), 1);

    // 同一キー・異内容の誤スキップ防止 -> エラーで検知
    let key_mismatch = app.execute_idempotent_transaction(
        &pid,
        ExecuteIdempotentTransactionRequest {
            idempotency_key: Some("k_prep_ep1_a".to_string()),
            expected_project_id: Some(pid.clone()),
            label: "別内容の誤再利用".to_string(),
            source_label: "MCP".to_string(),
            steps: vec![EditTransactionStep::RenameClip {
                target_clip_id: Some("scene_intro_a".to_string()),
                target_name_hint: None,
                new_name: "別内容".to_string(),
            }],
            expected_target_hashes: BTreeMap::new(),
        },
    );
    assert!(
        key_mismatch.is_err(),
        "same idempotency key with different payload must fail"
    );

    // 5. 適用前競合検出: 古いハッシュでの提案は上書きせず Conflicted で停止
    let conflict = app
        .execute_idempotent_transaction(
            &pid,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("k_stale_conflict".to_string()),
                expected_project_id: Some(pid.clone()),
                label: "古い基準からの上書き候補".to_string(),
                source_label: "MCP".to_string(),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("scene_intro_a".to_string()),
                    target_name_hint: None,
                    new_name: "上書き禁止".to_string(),
                }],
                expected_target_hashes: BTreeMap::from([(
                    "scene_intro_a".to_string(),
                    "000000000000stale".to_string(),
                )]),
            },
        )
        .expect("conflict recorded");
    assert!(conflict.conflicted);
    assert!(!conflict.applied);
    assert_eq!(conflict.record.status, EditTransactionStatus::Conflicted);
    assert_eq!(
        app.get_timeline(&pid).expect("tl").tracks[0].clips[0].name,
        "導入シーン（第1話・整備済）"
    );

    // 6. 適用後の人手修正保護: 一括取り消し前に人が修正すると force=false では停止する
    app.update_clip_adjustment(
        &pid,
        "v1",
        "scene_intro_a",
        ClipColorAdjustment {
            exposure: 0.4,
            ..ClipColorAdjustment::default()
        },
        "gui",
    )
    .expect("human edit after tx");
    assert!(
        app.undo_edit_transaction(&pid, &first.record.tx_id, false)
            .is_err(),
        "undo must stop when human edited target after tx"
    );

    // 明示 force=true で一括取り消し -> 3 ステップ全部を 1 回で完全復帰 & 二重取り消し防止
    let undone = app
        .undo_edit_transaction(&pid, &first.record.tx_id, true)
        .expect("force undo");
    assert_eq!(undone.status, EditTransactionStatus::Undone);
    let after_undo = app.get_timeline(&pid).expect("after undo");
    assert_eq!(after_undo.tracks[0].clips[0].name, "導入シーン");
    assert!(after_undo.tracks[1].clips.is_empty());
    assert!(after_undo.clip_scene_settings.is_empty());
    assert!(
        app.undo_edit_transaction(&pid, &first.record.tx_id, true)
            .is_err(),
        "double undo must fail"
    );

    // 7. MCP 3 ツール登録確認
    let tools = default_mcp_tools();
    for expected in [
        "execute_idempotent_transaction",
        "list_edit_transactions",
        "undo_edit_transaction",
    ] {
        assert!(
            tools.iter().any(|t| t.name == expected),
            "missing MCP tool: {expected}"
        );
    }
}

#[test]
fn issue_481_sht_reload_and_real_mp4_export_parity() {
    if resolve_media_binary(MediaBinary::Ffmpeg).is_err() {
        eprintln!("skipping issue_481_sht_reload_and_real_mp4_export_parity: no ffmpeg");
        return;
    }
    let dir = TempDir::new("parity");
    let (app, pid, _) = make_project_with_two_same_named_scenes(&dir);

    let outcome = app
        .execute_idempotent_transaction(
            &pid,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("k_grade_scene_a".to_string()),
                expected_project_id: Some(pid.clone()),
                label: "導入シーン A の構図・色調設定".to_string(),
                source_label: "CLI".to_string(),
                steps: vec![
                    EditTransactionStep::RenameClip {
                        target_clip_id: Some("scene_intro_a".to_string()),
                        target_name_hint: None,
                        new_name: "導入シーン A（確定版）".to_string(),
                    },
                    EditTransactionStep::UpdateClipTransform {
                        target_clip_id: Some("scene_intro_a".to_string()),
                        target_name_hint: None,
                        transform: ClipTransform {
                            zoom: 1.0,
                            opacity: 1.0,
                            ..ClipTransform::default()
                        },
                    },
                ],
                expected_target_hashes: BTreeMap::new(),
            },
        )
        .expect("tx apply");
    assert!(outcome.applied);

    let sht_path = dir.path("idempotent_481.sht");
    let sht_str = sht_path.to_str().expect("utf8 path");
    app.save_project_to_path(&pid, sht_str).expect("save sht");
    let preview_before = app
        .render_timeline_frame_at_index(&pid, 1, None)
        .expect("preview before")
        .bytes;

    let reloaded = ShitateyaApp::with_in_memory_presets();
    let r_pid = reloaded
        .open_project_from_path(sht_str, "gui")
        .expect("reopen sht")
        .document
        .id;
    assert_eq!(
        reloaded
            .list_edit_transactions(&r_pid)
            .expect("list txs")
            .len(),
        1
    );
    let preview_after = reloaded
        .render_timeline_frame_at_index(&r_pid, 1, None)
        .expect("preview after")
        .bytes;
    assert_eq!(
        preview_before, preview_after,
        "preview PNG must match bit-for-bit after .sht reload"
    );

    let mp4_path = dir.path("out_481.mp4");
    reloaded
        .export_video_with_encoding(
            &r_pid,
            &VideoExportSpec {
                output_path: mp4_path.to_string_lossy().to_string(),
                width: W,
                height: H,
                fps: FPS,
                mix_preset: AudioMixPreset::FullMix,
                include_subtitles: false,
            },
            &VideoEncodingSettings {
                quality: ExportQuality::Master,
                crf: Some(12),
                encoder_preset: Some(EncoderSpeed::Ultrafast),
                ..Default::default()
            },
        )
        .expect("export mp4");
    let p_img = decode_png_rgba(&preview_after);
    let m_img = extract_mp4_frame_rgba(&mp4_path, 1);
    let mae = compute_mae(&p_img, &m_img);
    assert!(mae <= 3.0, "preview vs MP4 MAE too high: {mae:.2}");
}
