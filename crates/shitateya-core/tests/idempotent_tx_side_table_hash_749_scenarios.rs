//! 利用者シナリオ: 自動編集の競合検知・取り消し保護における付帯設定反映（Issue #749）。
//!
//! 正本: `docs/system/scenarios/idempotent-tx-side-table-hash-749.md`

use std::collections::BTreeMap;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::idempotent_tx::{
    compute_clip_state_hash, EditTransactionStatus, EditTransactionStep,
    ExecuteIdempotentTransactionRequest,
};
use shitateya_core::features::timeline::domain::{
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, RationalFps, TimelineBlendMode,
    TimelineClip,
};

fn make_clip(id: &str, name: &str) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: "/virtual/intro.mp4".to_string(),
        start_ms: 0,
        duration_ms: 2_000,
        source_in_ms: 0,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        muted: true,
        fade_in_ms: 0,
        fade_out_ms: 0,
        fit_mode: None,
    }
}

#[test]
fn scenario_idempotent_tx_detects_side_table_human_edits() {
    let app = ShitateyaApp::new();
    let snap = app
        .create_project(
            "自動編集付帯設定保護".to_string(),
            CanvasSpec {
                width: 320,
                height: 180,
                fps: 24,
                background_hex: "#10141e".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = snap.document.id.clone();

    app.add_timeline_clip(
        &pid,
        "v1",
        make_clip("c1", "冒頭カット"),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add c1");

    // 1. 付帯設定なしの状態識別値
    let seq0 = app.get_timeline(&pid).expect("get seq0");
    let h_base = compute_clip_state_hash(&seq0, "c1").expect("h_base");
    println!("H_BASE={h_base}");

    // 2. 合成モード変更後の競合停止確認
    app.set_clip_blend_mode(&pid, "c1", TimelineBlendMode::Multiply, "gui")
        .expect("set blend mode");
    let seq_blend = app.get_timeline(&pid).expect("get seq_blend");
    let h_blend = compute_clip_state_hash(&seq_blend, "c1").expect("h_blend");
    println!("H_BLEND={h_blend}");
    assert_ne!(h_blend, h_base, "合成モード変更で識別値が変わること");

    let conflict_outcome = app
        .execute_idempotent_transaction(
            &pid,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("tx_conflict_blend".to_string()),
                label: "冒頭リネーム".to_string(),
                source_label: "CLI".to_string(),
                expected_project_id: Some(pid.clone()),
                expected_target_hashes: BTreeMap::from([("c1".to_string(), h_base.clone())]),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: "上書き後の名前".to_string(),
                }],
            },
        )
        .expect("execute tx");
    println!(
        "CONFLICT_BLEND status={:?} conflicted={} applied={}",
        conflict_outcome.record.status, conflict_outcome.conflicted, conflict_outcome.applied
    );
    assert!(conflict_outcome.conflicted);
    assert_eq!(
        conflict_outcome.record.status,
        EditTransactionStatus::Conflicted
    );
    assert_eq!(
        app.get_timeline(&pid).unwrap().tracks[0].clips[0].name,
        "冒頭カット"
    );

    // 合成モードを戻して元フレームレート変更でも識別値変化を確認
    app.set_clip_blend_mode(&pid, "c1", TimelineBlendMode::Normal, "gui")
        .expect("reset blend");
    let h_blend_reset = compute_clip_state_hash(&app.get_timeline(&pid).unwrap(), "c1").unwrap();
    println!("H_BLEND_RESET={h_blend_reset}");
    assert_eq!(h_blend_reset, h_base, "Normal 復帰で基準識別値に戻ること");

    app.set_clip_source_fps(&pid, "c1", Some(RationalFps::from_integer(60)), "gui")
        .expect("set source fps");
    let h_fps = compute_clip_state_hash(&app.get_timeline(&pid).unwrap(), "c1").unwrap();
    println!("H_FPS_60={h_fps}");
    assert_ne!(h_fps, h_base, "元フレームレート変更で識別値が変わること");

    // 3. 適用後の付帯設定手直しに対する取り消し保護確認
    app.set_clip_source_fps(&pid, "c1", None, "gui")
        .expect("clear source fps");
    let applied = app
        .execute_idempotent_transaction(
            &pid,
            ExecuteIdempotentTransactionRequest {
                idempotency_key: Some("tx_apply_then_tweak".to_string()),
                label: "冒頭リネーム2".to_string(),
                source_label: "CLI".to_string(),
                expected_project_id: Some(pid.clone()),
                expected_target_hashes: BTreeMap::from([("c1".to_string(), h_base.clone())]),
                steps: vec![EditTransactionStep::RenameClip {
                    target_clip_id: Some("c1".to_string()),
                    target_name_hint: None,
                    new_name: "自動編集後".to_string(),
                }],
            },
        )
        .expect("apply tx");
    assert!(applied.applied);

    // 適用後に人が合成モードを変更
    app.set_clip_blend_mode(&pid, "c1", TimelineBlendMode::Screen, "gui")
        .expect("tweak blend after apply");
    let undo_refused = app.undo_edit_transaction(&pid, &applied.record.tx_id, false);
    println!("UNDO_REFUSED_IS_ERR={}", undo_refused.is_err());
    assert!(
        undo_refused.is_err(),
        "適用後の付帯設定手直し時は通常取り消しを拒否すること"
    );

    // 強制取り消しなら許可されること
    app.undo_edit_transaction(&pid, &applied.record.tx_id, true)
        .expect("force undo succeeds");
    assert_eq!(
        app.get_timeline(&pid).unwrap().tracks[0].clips[0].name,
        "冒頭カット"
    );
}
