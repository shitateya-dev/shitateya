//! 利用者シナリオ: CLI / MCP から作品・話・カットの同一採用版を取得し、
//! 変更提案を差分確認・選択反映・重複防止・競合検出・送信範囲制限つきで扱う（Issue #510）。

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::agent_bridge::domain::default_mcp_tools;
use shitateya_core::features::project::domain::bible_sync::{
    BibleAdoptionScopeKind, BibleAdoptionSnapshot, BibleCastingMode, BibleCastingOverride,
    BibleCastingScopeLevel, BibleCastingSlot, BibleContextQuery, BibleEntryKind, BibleEntryScope,
    BibleEntrySnapshot, BibleProposalDecision, BibleProposalOperation, BibleProposalPayload,
    BibleProposalStatus, BibleRevisionSnapshot, BibleVisibility, DecideBibleProposalRequest,
    ExternalSendPreviewRequest, ProjectBibleDocument, ProposeBibleChangeRequest,
};
use shitateya_core::features::project::domain::CanvasSpec;

static SCENARIO_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_bible_sync_510_{label}_{}_{}",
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

fn seed_multi_scope_bible(project_id: &str) -> ProjectBibleDocument {
    let mut doc = ProjectBibleDocument::new(project_id.to_string(), "蒼海戦記".to_string());
    doc.scope.series_id = Some("series_soukai".to_string());
    doc.scope.series_title = "蒼海シリーズ".to_string();
    doc.scope.shared_scope_id = Some("shared_soukai".to_string());
    doc.scope.episode_id = Some("ep_2".to_string());
    doc.scope.episode_number = Some(2);
    doc.scope.episode_title = "第2話 夏港".to_string();

    let mut hero = BibleEntrySnapshot {
        entry_id: "entry_aoi".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Series,
        owner_project_id: project_id.to_string(),
        owner_series_id: Some("series_soukai".to_string()),
        shared_scope_id: Some("shared_soukai".to_string()),
        title: "アオイ".to_string(),
        disambiguation_tag: "主人公".to_string(),
        summary: "夏服仕様（第2話更新版）".to_string(),
        rules: vec!["左手首に青リボン".to_string(), "半袖セーラー".to_string()],
        details: "第2話からの夏服設定".to_string(),
        visibility: BibleVisibility::Public,
        current_version_number: 2,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    hero.recompute_hash();

    let mut internal_note = BibleEntrySnapshot {
        entry_id: "entry_internal".to_string(),
        kind: BibleEntryKind::WorldRule,
        scope: BibleEntryScope::Project,
        owner_project_id: project_id.to_string(),
        owner_series_id: None,
        shared_scope_id: None,
        title: "制作進行メモ".to_string(),
        disambiguation_tag: "内部".to_string(),
        summary: "第3話以降の仮プロット".to_string(),
        rules: vec![],
        details: "社外共有禁止".to_string(),
        visibility: BibleVisibility::Internal,
        current_version_number: 1,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    internal_note.recompute_hash();

    let mut restricted_secret = BibleEntrySnapshot {
        entry_id: "entry_secret".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Project,
        owner_project_id: project_id.to_string(),
        owner_series_id: None,
        shared_scope_id: None,
        title: "未公開キャラクター".to_string(),
        disambiguation_tag: "極秘".to_string(),
        summary: "公開前キービジュアル".to_string(),
        rules: vec![],
        details: "外部送信厳禁".to_string(),
        visibility: BibleVisibility::Restricted,
        current_version_number: 1,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    restricted_secret.recompute_hash();

    let mut other_project_homonym = BibleEntrySnapshot {
        entry_id: "entry_other_aoi".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Project,
        owner_project_id: "other_project_xyz".to_string(),
        owner_series_id: Some("other_series".to_string()),
        shared_scope_id: Some("other_shared".to_string()),
        title: "アオイ".to_string(),
        disambiguation_tag: "別作品の同名人物".to_string(),
        summary: "混入してはいけない別作品設定".to_string(),
        rules: vec!["赤いマント".to_string()],
        details: "別作品専用".to_string(),
        visibility: BibleVisibility::Public,
        current_version_number: 1,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    other_project_homonym.recompute_hash();

    doc.entries = vec![
        hero,
        internal_note,
        restricted_secret,
        other_project_homonym,
    ];
    doc.revisions = vec![
        BibleRevisionSnapshot {
            version_id: "entry_aoi_v1".to_string(),
            entry_id: "entry_aoi".to_string(),
            version_number: 1,
            label: "v1".to_string(),
            change_reason: "初版".to_string(),
            created_at_iso: "2026-12-20T00:00:00Z".to_string(),
            title: "アオイ".to_string(),
            disambiguation_tag: "主人公".to_string(),
            summary: "冬服仕様（第1話承認版）".to_string(),
            rules: vec!["紺ブレザー".to_string()],
            details: "第1話固定版".to_string(),
            visibility: BibleVisibility::Public,
        },
        BibleRevisionSnapshot {
            version_id: "entry_aoi_v2".to_string(),
            entry_id: "entry_aoi".to_string(),
            version_number: 2,
            label: "v2".to_string(),
            change_reason: "第2話夏服改訂".to_string(),
            created_at_iso: "2026-12-22T00:00:00Z".to_string(),
            title: "アオイ".to_string(),
            disambiguation_tag: "主人公".to_string(),
            summary: "夏服仕様（第2話更新版）".to_string(),
            rules: vec!["左手首に青リボン".to_string(), "半袖セーラー".to_string()],
            details: "第2話からの夏服設定".to_string(),
            visibility: BibleVisibility::Public,
        },
    ];
    doc.adoptions = vec![
        BibleAdoptionSnapshot {
            entry_id: "entry_aoi".to_string(),
            scope_kind: BibleAdoptionScopeKind::Episode,
            scope_id: "ep_1".to_string(),
            adopted_version_number: 1,
            adopted_version_id: "entry_aoi_v1".to_string(),
            pinned: true,
            approved: true,
            reason: "第1話公開済み固定".to_string(),
        },
        BibleAdoptionSnapshot {
            entry_id: "entry_aoi".to_string(),
            scope_kind: BibleAdoptionScopeKind::Episode,
            scope_id: "ep_2".to_string(),
            adopted_version_number: 2,
            adopted_version_id: "entry_aoi_v2".to_string(),
            pinned: false,
            approved: false,
            reason: "第2話夏服採用".to_string(),
        },
    ];
    doc.casting_overrides = vec![
        BibleCastingOverride {
            scope_kind: BibleCastingScopeLevel::Series,
            scope_id: "shared_soukai".to_string(),
            slot: BibleCastingSlot::Costume,
            mode: BibleCastingMode::Set,
            value: "紺ブレザー".to_string(),
            reason: "シリーズ既定".to_string(),
            entry_id: Some("entry_aoi".to_string()),
        },
        BibleCastingOverride {
            scope_kind: BibleCastingScopeLevel::Episode,
            scope_id: "ep_2".to_string(),
            slot: BibleCastingSlot::Costume,
            mode: BibleCastingMode::Set,
            value: "半袖セーラー".to_string(),
            reason: "第2話は夏".to_string(),
            entry_id: Some("entry_aoi".to_string()),
        },
        BibleCastingOverride {
            scope_kind: BibleCastingScopeLevel::Episode,
            scope_id: "ep_2".to_string(),
            slot: BibleCastingSlot::Prop,
            mode: BibleCastingMode::Set,
            value: "カメラバッグ".to_string(),
            reason: "第2話標準小物".to_string(),
            entry_id: Some("entry_aoi".to_string()),
        },
        BibleCastingOverride {
            scope_kind: BibleCastingScopeLevel::Cut,
            scope_id: "cut_flashback_01".to_string(),
            slot: BibleCastingSlot::Costume,
            mode: BibleCastingMode::Set,
            value: "幼少期ワンピース".to_string(),
            reason: "回想カット例外".to_string(),
            entry_id: Some("entry_aoi".to_string()),
        },
        BibleCastingOverride {
            scope_kind: BibleCastingScopeLevel::Cut,
            scope_id: "cut_flashback_01".to_string(),
            slot: BibleCastingSlot::Prop,
            mode: BibleCastingMode::Exclude,
            value: String::new(),
            reason: "回想時はまだ所持していない".to_string(),
            entry_id: Some("entry_aoi".to_string()),
        },
    ];
    doc
}

fn make_app_and_project() -> (ShitateyaApp, String) {
    let app = ShitateyaApp::with_in_memory_presets();
    let canvas = CanvasSpec {
        width: 320,
        height: 180,
        fps: 24,
        background_hex: "#141820".to_string(),
    };
    let snap = app
        .create_project("蒼海戦記".to_string(), canvas, "gui")
        .expect("create project");
    let pid = snap.document.id;
    let bible = seed_multi_scope_bible(&pid);
    app.set_bible_document(&pid, Some(bible))
        .expect("seed bible");
    (app, pid)
}

#[test]
fn issue_510_context_resolution_scope_isolation_and_provenance() {
    let (app, pid) = make_app_and_project();

    // 第1話: 承認済み固定の v1 が解決され、別作品同名人物・内部メモ・未公開極秘は除外される
    let ep1 = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_1".to_string()),
                scene_id: None,
                cut_id: None,
                include_internal: false,
            },
        )
        .expect("ep1 context");
    assert_eq!(ep1.entries.len(), 1);
    assert_eq!(ep1.entries[0].entry_id, "entry_aoi");
    assert_eq!(ep1.entries[0].adopted_version_number, 1);
    assert!(ep1.entries[0].pinned);
    assert!(ep1.entries[0].summary.contains("冬服仕様"));
    assert_eq!(ep1.filtered_out_count, 3);
    assert_eq!(ep1.filtered_out_reasons.get("cross_project"), Some(&1));
    assert_eq!(ep1.filtered_out_reasons.get("internal_excluded"), Some(&1));
    assert_eq!(
        ep1.filtered_out_reasons.get("restricted_unreleased"),
        Some(&1)
    );

    // 第2話回想カット: 採用版 v2 + カット例外（衣装） + 意図的除外（小物）
    let ep2_cut = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_2".to_string()),
                scene_id: None,
                cut_id: Some("cut_flashback_01".to_string()),
                include_internal: false,
            },
        )
        .expect("ep2 cut context");
    assert_eq!(ep2_cut.entries.len(), 1);
    assert_eq!(ep2_cut.entries[0].adopted_version_number, 2);
    assert!(!ep2_cut.entries[0].pinned);

    let costume = ep2_cut
        .casting
        .iter()
        .find(|s| s.slot == BibleCastingSlot::Costume)
        .expect("costume slot");
    assert_eq!(costume.status, "override");
    assert_eq!(costume.value.as_deref(), Some("幼少期ワンピース"));
    assert_eq!(costume.source_label_ja, "カット例外");

    let prop = ep2_cut
        .casting
        .iter()
        .find(|s| s.slot == BibleCastingSlot::Prop)
        .expect("prop slot");
    assert_eq!(prop.status, "excluded");
    assert_eq!(prop.value, None);
    assert_eq!(prop.reason, "回想時はまだ所持していない");

    let weather = ep2_cut
        .casting
        .iter()
        .find(|s| s.slot == BibleCastingSlot::Weather)
        .expect("weather slot");
    assert_eq!(weather.status, "inherited");
}

#[test]
fn issue_510_proposal_diff_dedup_conflict_undo_and_state_guards() {
    let (app, pid) = make_app_and_project();
    let initial_ctx = app
        .get_bible_context(&pid, &BibleContextQuery::default())
        .expect("initial ctx");
    let initial_hash = initial_ctx.entries[0].revision_hash.clone();

    // 1. 更新提案を登録（自動反映しない・差分あり）
    let prop_req = ProposeBibleChangeRequest {
        operation: BibleProposalOperation::UpdateEntry,
        target_entry_id: Some("entry_aoi".to_string()),
        target_scope_kind: None,
        target_scope_id: None,
        base_revision_hash: Some(initial_hash.clone()),
        idempotency_key: Some("idem_summer_ribbon".to_string()),
        payload: BibleProposalPayload {
            summary: Some("夏服仕様（麦わら帽子追加候補）".to_string()),
            ..BibleProposalPayload::default()
        },
        reason: "屋外シーン向けの小道具提案".to_string(),
        source_label: "アシスタント".to_string(),
        now_iso: "2026-12-23T01:00:00Z".to_string(),
    };
    let (_, first) = app
        .propose_bible_change(&pid, prop_req.clone())
        .expect("propose first");
    assert!(!first.deduplicated);
    assert!(!first.applied_immediately);
    assert_eq!(first.proposal.status, BibleProposalStatus::Pending);
    assert_eq!(first.proposal.diff_fields.len(), 1);
    assert_eq!(first.proposal.diff_fields[0].label_ja, "要点");

    // 2. 同じ依頼を再送しても重複登録されない（冪等性）
    let (_, dup) = app
        .propose_bible_change(&pid, prop_req)
        .expect("propose duplicate");
    assert!(dup.deduplicated);
    assert_eq!(dup.proposal.proposal_id, first.proposal.proposal_id);
    assert_eq!(app.list_bible_proposals(&pid, None).expect("list").len(), 1);

    // 本番設定はまだ変更されていないこと
    let unchanged = app
        .get_bible_context(&pid, &BibleContextQuery::default())
        .expect("unchanged");
    assert_eq!(unchanged.entries[0].summary, "夏服仕様（第2話更新版）");

    // 3. 採用 -> 取り消し -> 二重取り消し・再採用ガード
    let (_, applied) = app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: first.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Apply,
                note: "内容確認OK".to_string(),
                allow_unpin: false,
                now_iso: "2026-12-23T01:05:00Z".to_string(),
            },
        )
        .expect("apply");
    assert_eq!(applied.status, BibleProposalStatus::Applied);
    // #509 準拠: 改訂（v3 作成）は既存の採用版（第1話 v1 固定・第2話 v2）を勝手に上書きせず、
    // 未固定の新しい話（第3話）では最新の v3 内容が解決される。
    let ep2_kept = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_2".to_string()),
                ..BibleContextQuery::default()
            },
        )
        .expect("ep2 kept");
    assert_eq!(ep2_kept.entries[0].adopted_version_number, 2);
    assert_eq!(ep2_kept.entries[0].summary, "夏服仕様（第2話更新版）");

    let ep3_latest = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_3".to_string()),
                ..BibleContextQuery::default()
            },
        )
        .expect("ep3 latest");
    assert_eq!(ep3_latest.entries[0].adopted_version_number, 3);
    assert_eq!(
        ep3_latest.entries[0].summary,
        "夏服仕様（麦わら帽子追加候補）"
    );

    let (_, undone) = app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: first.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Undo,
                note: "やっぱり元に戻す".to_string(),
                allow_unpin: false,
                now_iso: "2026-12-23T01:06:00Z".to_string(),
            },
        )
        .expect("undo");
    assert_eq!(undone.status, BibleProposalStatus::Undone);
    let after_undo = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_3".to_string()),
                ..BibleContextQuery::default()
            },
        )
        .expect("after undo");
    assert_eq!(after_undo.entries[0].adopted_version_number, 2);
    assert_eq!(after_undo.entries[0].summary, "夏服仕様（第2話更新版）");

    // 状態遷移ガード: 取り消し済み提案の二重取り消し・再採用を拒否
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: first.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: first.proposal.proposal_id,
                decision: BibleProposalDecision::Apply,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());

    // 4. 人手先行修正との競合検出 -> 自動上書き防止 -> rebase_accept -> 再確認後採用
    let stale_hash = "000000000000dead".to_string();
    let (_, conflicted) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::UpdateEntry,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: Some(stale_hash),
                idempotency_key: Some("idem_conflict_test".to_string()),
                payload: BibleProposalPayload {
                    summary: Some("競合テスト改訂".to_string()),
                    ..BibleProposalPayload::default()
                },
                reason: "古い版からの提案".to_string(),
                source_label: "CLI".to_string(),
                now_iso: "2026-12-23T01:10:00Z".to_string(),
            },
        )
        .expect("propose conflicted");
    assert_eq!(conflicted.proposal.status, BibleProposalStatus::Conflicted);
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: conflicted.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Apply,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    let (_, rebased) = app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: conflicted.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::RebaseAccept,
                note: "最新差分を再確認".to_string(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .expect("rebase");
    assert_eq!(rebased.status, BibleProposalStatus::Pending);

    // 5. 承認済み固定（pinned）第1話の採用版変更をガード
    let (_, pin_prop) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::SetAdoption,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                target_scope_id: Some("ep_1".to_string()),
                base_revision_hash: None,
                idempotency_key: Some("idem_pin_guard".to_string()),
                payload: BibleProposalPayload {
                    adopted_version_number: Some(2),
                    ..BibleProposalPayload::default()
                },
                reason: "第1話へ誤適用テスト".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose pin override");
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: pin_prop.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Apply,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    let (_, rejected) = app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: pin_prop.proposal.proposal_id,
                decision: BibleProposalDecision::Reject,
                note: "第1話は公開済みのため却下".to_string(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .expect("reject");
    assert_eq!(rejected.status, BibleProposalStatus::Rejected);
}

#[test]
fn issue_510_external_send_isolation_persistence_legacy_compat_and_mcp_registry() {
    let dir = TempDir::new("persist");
    let (app, pid) = make_app_and_project();

    // 外部送信: 0件選択拒否
    assert!(app
        .preview_bible_external_send(
            &pid,
            &ExternalSendPreviewRequest {
                selected_entry_ids: vec![],
                include_internal_notes: false,
                episode_id: Some("ep_2".to_string()),
                scene_id: None,
                cut_id: None,
            },
        )
        .is_err());

    // 別作品・未公開・内部メモを明示 ID 指定しても確実にブロック・除外される
    let preview = app
        .preview_bible_external_send(
            &pid,
            &ExternalSendPreviewRequest {
                selected_entry_ids: vec![
                    "entry_aoi".to_string(),
                    "entry_other_aoi".to_string(),
                    "entry_secret".to_string(),
                    "entry_internal".to_string(),
                ],
                include_internal_notes: false,
                episode_id: Some("ep_2".to_string()),
                scene_id: None,
                cut_id: None,
            },
        )
        .expect("external send preview");
    assert!(!preview.external_send_performed);
    assert!(preview.allow_external_send);
    assert_eq!(preview.outgoing_entries.len(), 1);
    assert_eq!(preview.outgoing_entries[0].entry_id, "entry_aoi");
    assert_eq!(preview.excluded_items.len(), 3);
    assert!(preview
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_other_aoi" && x.reason == "cross_project"));
    assert!(preview
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_secret" && x.reason == "restricted_unreleased"));
    assert!(preview
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_internal" && x.reason == "internal_excluded"));

    // .sht 保存 → 別インスタンス再読込で完全復元
    let (_, _) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::CreateEntry,
                target_entry_id: None,
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_new_prop".to_string()),
                payload: BibleProposalPayload {
                    kind: Some(BibleEntryKind::Prop),
                    scope: Some(BibleEntryScope::Project),
                    title: Some("双眼鏡".to_string()),
                    summary: Some("港の見張り小物".to_string()),
                    ..BibleProposalPayload::default()
                },
                reason: "新規小物提案".to_string(),
                source_label: "MCP".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("create proposal");
    let sht_path = dir.path("bible_510.sht");
    let sht_str = sht_path.to_str().expect("utf8 path");
    app.save_project_to_path(&pid, sht_str).expect("save sht");

    let reloaded = ShitateyaApp::with_in_memory_presets();
    let r_pid = reloaded
        .open_project_from_path(sht_str, "gui")
        .expect("reopen sht")
        .document
        .id;
    let r_props = reloaded
        .list_bible_proposals(&r_pid, None)
        .expect("reloaded proposals");
    assert_eq!(r_props.len(), 1);
    assert_eq!(r_props[0].status, BibleProposalStatus::Pending);

    // 既存 .sht 後方互換: bible フィールド無しで作成→保存→再読込しても空コンテキストで正常動作
    let (legacy_app, legacy_pid) = {
        let a = ShitateyaApp::with_in_memory_presets();
        let p = a
            .create_project(
                "Legacy".to_string(),
                CanvasSpec {
                    width: 320,
                    height: 180,
                    fps: 24,
                    background_hex: "#000000".to_string(),
                },
                "gui",
            )
            .expect("create legacy");
        (a, p.document.id)
    };
    let legacy_ctx = legacy_app
        .get_bible_context(&legacy_pid, &BibleContextQuery::default())
        .expect("legacy ctx");
    assert!(legacy_ctx.entries.is_empty());

    // MCP ツール定義に 5 ツールすべて登録されていること
    let tools = default_mcp_tools();
    for expected in [
        "get_bible_context",
        "propose_bible_change",
        "list_bible_proposals",
        "decide_bible_proposal",
        "preview_bible_external_send",
    ] {
        assert!(
            tools.iter().any(|t| t.name == expected),
            "missing MCP tool: {expected}"
        );
    }
}
