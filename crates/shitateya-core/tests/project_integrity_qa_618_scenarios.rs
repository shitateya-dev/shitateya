//! 利用者シナリオ: 作品の保存・素材整理・設定同期・デザイン取り込みにおける保護と整合性（Issue #618）
//!
//! 正本: `docs/system/scenarios/project-integrity-qa-618.md`

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::{Rgba, RgbaImage};
use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::application::flows::LayerPatch;
use shitateya_core::features::project::domain::asset_links::safe_relative_companion_subpath;
use shitateya_core::features::project::domain::bible_sync::{
    BibleAdoptionScopeKind, BibleAdoptionSnapshot, BibleCastingMode, BibleCastingOverride,
    BibleCastingScopeLevel, BibleCastingSlot, BibleContextQuery, BibleEntryKind, BibleEntryScope,
    BibleEntrySnapshot, BibleProposalDecision, BibleProposalOperation, BibleProposalPayload,
    BibleProposalStatus, BibleRevisionSnapshot, BibleVisibility, DecideBibleProposalRequest,
    ExternalSendPreviewRequest, ProjectBibleDocument, ProposeBibleChangeRequest,
};
use shitateya_core::features::project::domain::{
    normalize_project_save_path, BlendMode, CanvasSpec, LayerKind,
};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_qa618_{label}_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp dir");
        let root = fs::canonicalize(&root).unwrap_or(root);
        Self { root }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn s(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn make_app_with_canvas(name: &str, w: u32, h: u32) -> (ShitateyaApp, String) {
    let app = ShitateyaApp::with_in_memory_presets();
    let snap = app
        .create_project(
            name.to_string(),
            CanvasSpec {
                width: w,
                height: h,
                fps: 30,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    (app, snap.document.id)
}

fn seed_bible_for_visibility_and_scope_qa(project_id: &str) -> ProjectBibleDocument {
    let mut bible = ProjectBibleDocument::new(project_id.to_string(), "保護確認作品".to_string());
    bible.scope.series_id = Some("series_qa".to_string());
    bible.scope.shared_scope_id = Some("shared_qa".to_string());
    // `episode_id` を明示することで Project / Episode の取り違えフォールバックを確実に検出する。
    bible.scope.episode_id = Some("ep_1".to_string());
    bible.scope.episode_number = Some(1);

    let mut hero = BibleEntrySnapshot {
        entry_id: "entry_aoi".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Series,
        owner_project_id: project_id.to_string(),
        owner_series_id: Some("series_qa".to_string()),
        shared_scope_id: Some("shared_qa".to_string()),
        title: "アオイ".to_string(),
        disambiguation_tag: "主人公".to_string(),
        summary: "公開済みの第2話設定".to_string(),
        rules: vec![],
        details: "公開本文".to_string(),
        visibility: BibleVisibility::Public,
        current_version_number: 2,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    hero.recompute_hash();

    let mut note = BibleEntrySnapshot {
        entry_id: "entry_note".to_string(),
        kind: BibleEntryKind::WorldRule,
        scope: BibleEntryScope::Project,
        owner_project_id: project_id.to_string(),
        owner_series_id: None,
        shared_scope_id: None,
        title: "進行ルール".to_string(),
        disambiguation_tag: String::new(),
        summary: "公開された第2話ルール".to_string(),
        rules: vec![],
        details: "公開ルール".to_string(),
        visibility: BibleVisibility::Public,
        current_version_number: 2,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    note.recompute_hash();

    let mut foreign = BibleEntrySnapshot {
        entry_id: "entry_foreign".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Project,
        owner_project_id: "other_proj".to_string(),
        owner_series_id: Some("other_series".to_string()),
        shared_scope_id: Some("other_shared".to_string()),
        title: "別作品人物".to_string(),
        disambiguation_tag: String::new(),
        summary: "別作品専用".to_string(),
        rules: vec![],
        details: "漏洩禁止".to_string(),
        visibility: BibleVisibility::Public,
        current_version_number: 1,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    foreign.recompute_hash();

    bible.entries = vec![hero, note, foreign];
    bible.revisions = vec![
        BibleRevisionSnapshot {
            version_id: "entry_aoi_v1".to_string(),
            entry_id: "entry_aoi".to_string(),
            version_number: 1,
            label: "v1".to_string(),
            change_reason: "初版極秘".to_string(),
            created_at_iso: "2026-12-20T00:00:00Z".to_string(),
            title: "アオイ".to_string(),
            disambiguation_tag: "極秘".to_string(),
            summary: "未公開ネタバレ設定".to_string(),
            rules: vec!["外部公開厳禁".to_string()],
            details: "極秘詳細".to_string(),
            visibility: BibleVisibility::Restricted,
        },
        BibleRevisionSnapshot {
            version_id: "entry_aoi_v2".to_string(),
            entry_id: "entry_aoi".to_string(),
            version_number: 2,
            label: "v2".to_string(),
            change_reason: "公開版".to_string(),
            created_at_iso: "2026-12-22T00:00:00Z".to_string(),
            title: "アオイ".to_string(),
            disambiguation_tag: "主人公".to_string(),
            summary: "公開済みの第2話設定".to_string(),
            rules: vec![],
            details: "公開本文".to_string(),
            visibility: BibleVisibility::Public,
        },
        BibleRevisionSnapshot {
            version_id: "entry_note_v1".to_string(),
            entry_id: "entry_note".to_string(),
            version_number: 1,
            label: "v1".to_string(),
            change_reason: "内部下書き".to_string(),
            created_at_iso: "2026-12-20T00:00:00Z".to_string(),
            title: "進行ルール".to_string(),
            disambiguation_tag: "内部".to_string(),
            summary: "社外秘メモ".to_string(),
            rules: vec![],
            details: "内部メモ詳細".to_string(),
            visibility: BibleVisibility::Internal,
        },
        BibleRevisionSnapshot {
            version_id: "entry_note_v2".to_string(),
            entry_id: "entry_note".to_string(),
            version_number: 2,
            label: "v2".to_string(),
            change_reason: "公開版".to_string(),
            created_at_iso: "2026-12-22T00:00:00Z".to_string(),
            title: "進行ルール".to_string(),
            disambiguation_tag: String::new(),
            summary: "公開された第2話ルール".to_string(),
            rules: vec![],
            details: "公開ルール".to_string(),
            visibility: BibleVisibility::Public,
        },
    ];
    bible.adoptions = vec![
        BibleAdoptionSnapshot {
            entry_id: "entry_aoi".to_string(),
            scope_kind: BibleAdoptionScopeKind::Episode,
            scope_id: "ep_1".to_string(),
            adopted_version_number: 1,
            adopted_version_id: "entry_aoi_v1".to_string(),
            pinned: true,
            approved: true,
            reason: "第1話固定（極秘版）".to_string(),
        },
        BibleAdoptionSnapshot {
            entry_id: "entry_note".to_string(),
            scope_kind: BibleAdoptionScopeKind::Episode,
            scope_id: "ep_1".to_string(),
            adopted_version_number: 1,
            adopted_version_id: "entry_note_v1".to_string(),
            pinned: false,
            approved: false,
            reason: "第1話内部メモ版".to_string(),
        },
        BibleAdoptionSnapshot {
            entry_id: "entry_aoi".to_string(),
            scope_kind: BibleAdoptionScopeKind::Episode,
            scope_id: "ep_2".to_string(),
            adopted_version_number: 2,
            adopted_version_id: "entry_aoi_v2".to_string(),
            pinned: false,
            approved: false,
            reason: "第2話公開版".to_string(),
        },
        BibleAdoptionSnapshot {
            entry_id: "entry_note".to_string(),
            scope_kind: BibleAdoptionScopeKind::Episode,
            scope_id: "ep_2".to_string(),
            adopted_version_number: 2,
            adopted_version_id: "entry_note_v2".to_string(),
            pinned: false,
            approved: false,
            reason: "第2話公開版".to_string(),
        },
    ];
    bible.casting_overrides = vec![
        BibleCastingOverride {
            scope_kind: BibleCastingScopeLevel::Episode,
            scope_id: "ep_1".to_string(),
            slot: BibleCastingSlot::Costume,
            mode: BibleCastingMode::Set,
            value: "極秘衣装".to_string(),
            reason: "第1話極秘".to_string(),
            entry_id: Some("entry_aoi".to_string()),
        },
        BibleCastingOverride {
            scope_kind: BibleCastingScopeLevel::Episode,
            scope_id: "ep_1".to_string(),
            slot: BibleCastingSlot::BrandNote,
            mode: BibleCastingMode::Set,
            value: "内部注記".to_string(),
            reason: "内部".to_string(),
            entry_id: Some("entry_note".to_string()),
        },
    ];
    bible
}

#[test]
fn scenario_a_bible_revision_visibility_scope_and_undo_guards() {
    let (app, pid) = make_app_with_canvas("設定保護QA", 320, 180);
    let seed = seed_bible_for_visibility_and_scope_qa(&pid);
    app.set_bible_document(&pid, Some(seed))
        .expect("seed bible");

    // 1. 過去版が Restricted / Internal の ep_1 は現在版が Public でも除外され、関連 casting_overrides も非表示
    let ep1 = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_1".to_string()),
                include_internal: false,
                ..Default::default()
            },
        )
        .expect("get ep1 context");
    assert!(
        ep1.entries.is_empty(),
        "ep_1 must exclude Restricted v1 and Internal v1 even when latest v2 is Public: {:?}",
        ep1.entries
    );
    assert_eq!(
        ep1.filtered_out_reasons.get("restricted_unreleased"),
        Some(&1)
    );
    assert_eq!(ep1.filtered_out_reasons.get("internal_excluded"), Some(&1));
    assert_eq!(ep1.filtered_out_reasons.get("cross_project"), Some(&1));
    assert!(ep1
        .casting
        .iter()
        .all(|slot| slot.slot != BibleCastingSlot::Costume || slot.value.is_none()));
    assert!(ep1
        .casting
        .iter()
        .all(|slot| slot.slot != BibleCastingSlot::BrandNote || slot.value.is_none()));

    // include_internal: true でも Restricted v1 とその override は常に除外
    let ep1_internal = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_1".to_string()),
                include_internal: true,
                ..Default::default()
            },
        )
        .expect("get ep1 context with internal");
    assert_eq!(ep1_internal.entries.len(), 1);
    assert_eq!(ep1_internal.entries[0].entry_id, "entry_note");
    assert_eq!(ep1_internal.entries[0].adopted_version_number, 1);
    assert!(ep1_internal
        .casting
        .iter()
        .all(|slot| slot.slot != BibleCastingSlot::Costume || slot.value.is_none()));

    // 外部送信プレビュー（include_internal_notes: false）で両方除外
    let send_ep1 = app
        .preview_bible_external_send(
            &pid,
            &ExternalSendPreviewRequest {
                selected_entry_ids: vec!["entry_aoi".to_string(), "entry_note".to_string()],
                include_internal_notes: false,
                episode_id: Some("ep_1".to_string()),
                scene_id: None,
                cut_id: None,
            },
        )
        .expect("preview ep1");
    assert!(!send_ep1.allow_external_send);
    assert!(send_ep1.outgoing_entries.is_empty());
    assert!(send_ep1
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_aoi" && x.reason == "restricted_unreleased"));
    assert!(send_ep1
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_note" && x.reason == "internal_excluded"));

    // include_internal_notes: true でも Restricted v1 は送信不可
    let send_ep1_internal = app
        .preview_bible_external_send(
            &pid,
            &ExternalSendPreviewRequest {
                selected_entry_ids: vec!["entry_aoi".to_string(), "entry_note".to_string()],
                include_internal_notes: true,
                episode_id: Some("ep_1".to_string()),
                scene_id: None,
                cut_id: None,
            },
        )
        .expect("preview ep1 with internal");
    assert_eq!(send_ep1_internal.outgoing_entries.len(), 1);
    assert_eq!(send_ep1_internal.outgoing_entries[0].entry_id, "entry_note");

    // 公開済みの ep_2 は両方利用可能
    let send_ep2 = app
        .preview_bible_external_send(
            &pid,
            &ExternalSendPreviewRequest {
                selected_entry_ids: vec!["entry_aoi".to_string(), "entry_note".to_string()],
                include_internal_notes: false,
                episode_id: Some("ep_2".to_string()),
                scene_id: None,
                cut_id: None,
            },
        )
        .expect("preview ep2");
    assert!(send_ep2.allow_external_send);
    assert_eq!(send_ep2.outgoing_entries.len(), 2);

    // 2. 別作品設定への AddCastingOverride 提案および適用時スコープ変更ガード
    assert!(app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::AddCastingOverride,
                target_entry_id: Some("entry_foreign".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                target_scope_id: Some("ep_2".to_string()),
                base_revision_hash: None,
                idempotency_key: Some("idem_foreign_ov".to_string()),
                payload: BibleProposalPayload {
                    casting_slot: Some(BibleCastingSlot::Prop),
                    casting_mode: Some(BibleCastingMode::Set),
                    casting_value: Some("不正小道具".to_string()),
                    ..Default::default()
                },
                reason: "越境提案".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .is_err());

    let (_, scoped_ov) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::AddCastingOverride,
                target_entry_id: Some("entry_note".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                target_scope_id: Some("ep_2".to_string()),
                base_revision_hash: None,
                idempotency_key: Some("idem_scope_shift_ov".to_string()),
                payload: BibleProposalPayload {
                    casting_slot: Some(BibleCastingSlot::Weather),
                    casting_mode: Some(BibleCastingMode::Set),
                    casting_value: Some("快晴".to_string()),
                    ..Default::default()
                },
                reason: "スコープ変更後適用".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose scoped ov");

    // 所有作品を別作品へ変更して適用拒否を検証
    let mut shifted = app.get_project(&pid).unwrap().document.bible.unwrap();
    shifted.entries[1].owner_project_id = "other_proj".to_string();
    app.set_bible_document(&pid, Some(shifted)).unwrap();
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: scoped_ov.proposal.proposal_id,
                decision: BibleProposalDecision::Apply,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    let mut restored = app.get_project(&pid).unwrap().document.bible.unwrap();
    restored.entries[1].owner_project_id = pid.clone();
    app.set_bible_document(&pid, Some(restored)).unwrap();

    // 3. SetAdoption の不正版番号拒否（0・存在しない版番号）
    for bad_ver in [0_u32, 99_u32] {
        assert!(app
            .propose_bible_change(
                &pid,
                ProposeBibleChangeRequest {
                    operation: BibleProposalOperation::SetAdoption,
                    target_entry_id: Some("entry_aoi".to_string()),
                    target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                    target_scope_id: Some("ep_2".to_string()),
                    base_revision_hash: None,
                    idempotency_key: Some(format!("idem_bad_ver_{bad_ver}")),
                    payload: BibleProposalPayload {
                        adopted_version_number: Some(bad_ver),
                        ..Default::default()
                    },
                    reason: "不正版テスト".to_string(),
                    source_label: "CLI".to_string(),
                    now_iso: String::new(),
                },
            )
            .is_err());
    }

    // Project スコープ省略時に episode_id ("ep_1") ではなく project_id へ保存され、
    // 作品全体の有効コンテキスト（未指定の話）に v1 採用・source="作品" として反映される
    let adoption_count_before = app
        .get_project(&pid)
        .unwrap()
        .document
        .bible
        .unwrap()
        .adoptions
        .len();
    let (_, proj_adopt) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::SetAdoption,
                target_entry_id: Some("entry_note".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Project),
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_proj_adopt".to_string()),
                payload: BibleProposalPayload {
                    adopted_version_number: Some(1),
                    ..Default::default()
                },
                reason: "作品既定版設定".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose project adoption");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: proj_adopt.proposal.proposal_id,
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply project adoption");
    let after_proj_adopt = app.get_project(&pid).unwrap().document.bible.unwrap();
    assert_eq!(after_proj_adopt.adoptions.len(), adoption_count_before + 1);
    assert!(after_proj_adopt.adoptions.iter().any(|a| {
        a.entry_id == "entry_note"
            && a.scope_kind == BibleAdoptionScopeKind::Project
            && a.scope_id == pid
            && a.adopted_version_number == 1
    }));
    assert!(!after_proj_adopt.adoptions.iter().any(|a| {
        a.entry_id == "entry_note"
            && a.scope_kind == BibleAdoptionScopeKind::Project
            && a.scope_id == "ep_1"
    }));
    let proj_ctx = app
        .get_bible_context(
            &pid,
            &BibleContextQuery {
                episode_id: Some("ep_unlisted".to_string()),
                include_internal: true,
                ..Default::default()
            },
        )
        .expect("context for unlisted episode");
    let note_ctx = proj_ctx
        .entries
        .iter()
        .find(|e| e.entry_id == "entry_note")
        .expect("entry_note visible with include_internal");
    assert_eq!(note_ctx.adopted_version_number, 1);
    assert_eq!(note_ctx.adoption_source_kind, "作品");

    // Series スコープ省略時の SetAdoption も project_id に保存され有効コンテキストへ反映される
    let (_, series_adopt) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::SetAdoption,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Series),
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_series_adopt".to_string()),
                payload: BibleProposalPayload {
                    adopted_version_number: Some(2),
                    ..Default::default()
                },
                reason: "シリーズ既定版".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose series adoption");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: series_adopt.proposal.proposal_id,
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply series adoption");
    let after_series_adopt = app.get_project(&pid).unwrap().document.bible.unwrap();
    assert!(after_series_adopt.adoptions.iter().any(|a| {
        a.entry_id == "entry_aoi"
            && a.scope_kind == BibleAdoptionScopeKind::Project
            && a.scope_id == pid
            && a.adopted_version_number == 2
    }));

    // CreateEntry 後に UpdateEntry や pinned 参照が入った状態での CreateEntry Undo を拒否
    let (_, created_prop) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::CreateEntry,
                target_entry_id: None,
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_create_then_edit".to_string()),
                payload: BibleProposalPayload {
                    kind: Some(BibleEntryKind::Prop),
                    scope: Some(BibleEntryScope::Project),
                    title: Some("ランタン".to_string()),
                    summary: Some("初版".to_string()),
                    ..Default::default()
                },
                reason: "新規小物".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose create");
    let (_, applied_create) = app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: created_prop.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Apply,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .expect("apply create");
    let new_eid = applied_create
        .undo_snapshot
        .as_ref()
        .and_then(|u| u.created_entry_id.clone())
        .expect("created_entry_id");
    let (_, upd_new) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::UpdateEntry,
                target_entry_id: Some(new_eid.clone()),
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_upd_new_prop".to_string()),
                payload: BibleProposalPayload {
                    summary: Some("改訂版".to_string()),
                    ..Default::default()
                },
                reason: "改訂".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose upd new");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: upd_new.proposal.proposal_id,
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply upd new");
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: created_prop.proposal.proposal_id,
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    assert!(app
        .get_project(&pid)
        .unwrap()
        .document
        .bible
        .unwrap()
        .entries
        .iter()
        .any(|e| e.entry_id == new_eid && e.current_version_number == 2));

    // CreateEntry 後に pinned 採用版から参照されている場合も Undo を拒否
    let (_, created_pinned) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::CreateEntry,
                target_entry_id: None,
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_create_then_pin".to_string()),
                payload: BibleProposalPayload {
                    kind: Some(BibleEntryKind::Prop),
                    scope: Some(BibleEntryScope::Project),
                    title: Some("コンパス".to_string()),
                    summary: Some("初版".to_string()),
                    ..Default::default()
                },
                reason: "固定参照テスト".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose create pinned");
    let (_, applied_cp) = app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: created_pinned.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Apply,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .expect("apply create pinned");
    let cp_eid = applied_cp
        .undo_snapshot
        .as_ref()
        .and_then(|u| u.created_entry_id.clone())
        .expect("created_entry_id");
    let mut cp_doc = app.get_project(&pid).unwrap().document.bible.unwrap();
    cp_doc.adoptions.push(BibleAdoptionSnapshot {
        entry_id: cp_eid.clone(),
        scope_kind: BibleAdoptionScopeKind::Episode,
        scope_id: "ep_1".to_string(),
        adopted_version_number: 1,
        adopted_version_id: format!("{cp_eid}_v1"),
        pinned: true,
        approved: true,
        reason: "第1話で固定参照".to_string(),
    });
    app.set_bible_document(&pid, Some(cp_doc)).unwrap();
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: created_pinned.proposal.proposal_id,
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());

    // UpdateEntry と SetAdoption の適用時スコープ変更拒否も確認
    for (op, key, payload) in [
        (
            BibleProposalOperation::UpdateEntry,
            "idem_scope_shift_upd",
            BibleProposalPayload {
                summary: Some("越境更新".to_string()),
                ..Default::default()
            },
        ),
        (
            BibleProposalOperation::SetAdoption,
            "idem_scope_shift_adopt",
            BibleProposalPayload {
                adopted_version_number: Some(2),
                ..Default::default()
            },
        ),
    ] {
        let (_, p) = app
            .propose_bible_change(
                &pid,
                ProposeBibleChangeRequest {
                    operation: op,
                    target_entry_id: Some("entry_note".to_string()),
                    target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                    target_scope_id: Some("ep_2".to_string()),
                    base_revision_hash: None,
                    idempotency_key: Some(key.to_string()),
                    payload,
                    reason: "スコープ変更後適用".to_string(),
                    source_label: "CLI".to_string(),
                    now_iso: String::new(),
                },
            )
            .expect("propose shifted");
        let mut shifted = app.get_project(&pid).unwrap().document.bible.unwrap();
        shifted.entries[1].owner_project_id = "other_proj".to_string();
        app.set_bible_document(&pid, Some(shifted)).unwrap();
        assert!(app
            .decide_bible_proposal(
                &pid,
                DecideBibleProposalRequest {
                    proposal_id: p.proposal.proposal_id,
                    decision: BibleProposalDecision::Apply,
                    note: String::new(),
                    allow_unpin: false,
                    now_iso: String::new(),
                },
            )
            .is_err());
        let mut restored = app.get_project(&pid).unwrap().document.bible.unwrap();
        restored.entries[1].owner_project_id = pid.clone();
        app.set_bible_document(&pid, Some(restored)).unwrap();
    }

    // Episode スコープ省略時の AddCastingOverride が project_id ではなく ep_1 へ保存される
    let (_, ep_ov) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::AddCastingOverride,
                target_entry_id: Some("entry_note".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_ep_ov".to_string()),
                payload: BibleProposalPayload {
                    casting_slot: Some(BibleCastingSlot::TimeOfDay),
                    casting_mode: Some(BibleCastingMode::Set),
                    casting_value: Some("夕方".to_string()),
                    ..Default::default()
                },
                reason: "第1話の時間帯".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose episode override");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: ep_ov.proposal.proposal_id,
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply episode override");
    let after_ep_ov = app.get_project(&pid).unwrap().document.bible.unwrap();
    assert!(after_ep_ov.casting_overrides.iter().any(|o| {
        o.scope_kind == BibleCastingScopeLevel::Episode
            && o.scope_id == "ep_1"
            && o.slot == BibleCastingSlot::TimeOfDay
            && o.value == "夕方"
    }));

    // 4. 古い UpdateEntry 提案の Undo が後続編集を破壊せず拒否され、逆順なら完全復元
    let (_, prop_a) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::UpdateEntry,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_upd_a".to_string()),
                payload: BibleProposalPayload {
                    summary: Some("提案A（v3）".to_string()),
                    ..Default::default()
                },
                reason: "A".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose A");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: prop_a.proposal.proposal_id.clone(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply A -> v3");

    let (_, prop_b) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::UpdateEntry,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_upd_b".to_string()),
                payload: BibleProposalPayload {
                    summary: Some("提案B（v4）".to_string()),
                    ..Default::default()
                },
                reason: "B".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose B");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: prop_b.proposal.proposal_id.clone(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply B -> v4");

    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: prop_a.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    let still_v4 = app.get_project(&pid).unwrap().document.bible.unwrap();
    assert_eq!(still_v4.entries[0].current_version_number, 4);
    assert_eq!(still_v4.entries[0].summary, "提案B（v4）");
    let a_state = still_v4
        .proposals
        .iter()
        .find(|p| p.proposal_id == prop_a.proposal.proposal_id)
        .unwrap();
    assert_eq!(a_state.status, BibleProposalStatus::Applied);
    assert!(a_state.undo_snapshot.is_some());

    // 逆順（B → A）なら v2 とリビジョン履歴が完全に復元される
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: prop_b.proposal.proposal_id,
            decision: BibleProposalDecision::Undo,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("undo B -> v3");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: prop_a.proposal.proposal_id,
            decision: BibleProposalDecision::Undo,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("undo A -> v2");
    let back_to_v2 = app.get_project(&pid).unwrap().document.bible.unwrap();
    assert_eq!(back_to_v2.entries[0].current_version_number, 2);
    assert!(!back_to_v2
        .revisions
        .iter()
        .any(|r| r.entry_id == "entry_aoi" && r.version_number >= 3));

    // SetAdoption 適用後に承認済み固定された場合、allow_unpin: false の Undo は拒否される
    let (_, ep2_adopt) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::SetAdoption,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                target_scope_id: Some("ep_2".to_string()),
                base_revision_hash: None,
                idempotency_key: Some("idem_ep2_pin_undo".to_string()),
                payload: BibleProposalPayload {
                    adopted_version_number: Some(1),
                    ..Default::default()
                },
                reason: "第2話切替".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose ep2 adopt");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: ep2_adopt.proposal.proposal_id.clone(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply ep2 adopt");
    let mut pinned_doc = app.get_project(&pid).unwrap().document.bible.unwrap();
    if let Some(a) = pinned_doc
        .adoptions
        .iter_mut()
        .find(|a| a.entry_id == "entry_aoi" && a.scope_id == "ep_2")
    {
        a.pinned = true;
    }
    app.set_bible_document(&pid, Some(pinned_doc)).unwrap();
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: ep2_adopt.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    let still_pinned = app.get_project(&pid).unwrap().document.bible.unwrap();
    assert!(still_pinned
        .adoptions
        .iter()
        .any(|a| a.entry_id == "entry_aoi" && a.scope_id == "ep_2" && a.pinned));

    // UpdateEntry 適用後に人手編集でハッシュが変化した場合も古い Undo を拒否
    let (_, manual_prop) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::UpdateEntry,
                target_entry_id: Some("entry_note".to_string()),
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some("idem_manual_edit_undo".to_string()),
                payload: BibleProposalPayload {
                    summary: Some("提案更新版".to_string()),
                    ..Default::default()
                },
                reason: "手動編集競合".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose manual");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: manual_prop.proposal.proposal_id.clone(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply manual");
    let mut manual_doc = app.get_project(&pid).unwrap().document.bible.unwrap();
    if let Some(e) = manual_doc
        .entries
        .iter_mut()
        .find(|e| e.entry_id == "entry_note")
    {
        e.summary = "人手修正後の本文".to_string();
        e.recompute_hash();
    }
    app.set_bible_document(&pid, Some(manual_doc)).unwrap();
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: manual_prop.proposal.proposal_id,
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());

    // SetAdoption 適用後に非固定のまま別版へ上書きされた場合も古い Undo を拒否
    let (_, adopt_ow) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::SetAdoption,
                target_entry_id: Some("entry_note".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                target_scope_id: Some("ep_2".to_string()),
                base_revision_hash: None,
                idempotency_key: Some("idem_adopt_overwrite_undo".to_string()),
                payload: BibleProposalPayload {
                    adopted_version_number: Some(1),
                    ..Default::default()
                },
                reason: "非固定上書きテスト".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose adopt ow");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: adopt_ow.proposal.proposal_id.clone(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply adopt ow");
    let mut ow_doc = app.get_project(&pid).unwrap().document.bible.unwrap();
    if let Some(a) = ow_doc
        .adoptions
        .iter_mut()
        .find(|a| a.entry_id == "entry_note" && a.scope_id == "ep_2")
    {
        a.adopted_version_number = 2;
        a.adopted_version_id = "entry_note_v2".to_string();
    }
    app.set_bible_document(&pid, Some(ow_doc)).unwrap();
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: adopt_ow.proposal.proposal_id,
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());

    // AddCastingOverride 適用後に別値へ上書きされた場合も古い提案の Undo を拒否
    let (_, ov_prop) = app
        .propose_bible_change(
            &pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::AddCastingOverride,
                target_entry_id: Some("entry_note".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Episode),
                target_scope_id: Some("ep_2".to_string()),
                base_revision_hash: None,
                idempotency_key: Some("idem_ov_overwrite_undo".to_string()),
                payload: BibleProposalPayload {
                    casting_slot: Some(BibleCastingSlot::Location),
                    casting_mode: Some(BibleCastingMode::Set),
                    casting_value: Some("港".to_string()),
                    ..Default::default()
                },
                reason: "場所設定".to_string(),
                source_label: "CLI".to_string(),
                now_iso: String::new(),
            },
        )
        .expect("propose ov");
    app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: ov_prop.proposal.proposal_id.clone(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply ov");
    let mut ov_edited = app.get_project(&pid).unwrap().document.bible.unwrap();
    if let Some(o) = ov_edited
        .casting_overrides
        .iter_mut()
        .find(|o| o.scope_id == "ep_2" && o.slot == BibleCastingSlot::Location)
    {
        o.value = "灯台（人手修正）".to_string();
    }
    app.set_bible_document(&pid, Some(ov_edited)).unwrap();
    assert!(app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: ov_prop.proposal.proposal_id,
                decision: BibleProposalDecision::Undo,
                note: String::new(),
                allow_unpin: false,
                now_iso: String::new(),
            },
        )
        .is_err());
    let still_lighthouse = app.get_project(&pid).unwrap().document.bible.unwrap();
    assert!(still_lighthouse
        .casting_overrides
        .iter()
        .any(|o| o.scope_id == "ep_2"
            && o.slot == BibleCastingSlot::Location
            && o.value == "灯台（人手修正）"));
}

#[test]
fn scenario_b_locked_layer_blocks_update_layer_except_pure_unlock() {
    let (app, pid) = make_app_with_canvas("ロック保護確認", 64, 64);
    let added = app
        .add_layer(&pid, "背景".to_string(), LayerKind::Image, None, "gui")
        .expect("add layer");
    let lid = added.document.layers[0].id.clone();

    let locked = app
        .set_layer_locked(&pid, &lid, true, "gui")
        .expect("lock layer");
    let locked_rev = locked.document.revision;
    let locked_can_undo = locked.can_undo;

    for bad_patch in [
        LayerPatch {
            name: Some("無断変更".to_string()),
            visible: None,
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: None,
        },
        LayerPatch {
            name: None,
            visible: None,
            opacity: Some(0.5),
            blend_mode: Some(BlendMode::Multiply),
            adjustment: None,
            locked: Some(false),
        },
        LayerPatch {
            name: Some("ロック維持で改名".to_string()),
            visible: None,
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: Some(true),
        },
    ] {
        assert!(app.update_layer(&pid, &lid, bad_patch, "gui").is_err());
    }

    let after_rejected = app.get_project(&pid).expect("reload state");
    assert_eq!(after_rejected.document.revision, locked_rev);
    assert_eq!(after_rejected.can_undo, locked_can_undo);
    assert!(after_rejected.document.layers[0].locked);
    assert_eq!(after_rejected.document.layers[0].name, "背景");
    assert_eq!(
        after_rejected.document.layers[0].blend_mode,
        BlendMode::Normal
    );

    app.update_layer(
        &pid,
        &lid,
        LayerPatch {
            name: None,
            visible: None,
            opacity: None,
            blend_mode: None,
            adjustment: None,
            locked: Some(false),
        },
        "gui",
    )
    .expect("unlock only succeeds");

    let updated = app
        .update_layer(
            &pid,
            &lid,
            LayerPatch {
                name: Some("編集後背景".to_string()),
                visible: None,
                opacity: Some(0.8),
                blend_mode: None,
                adjustment: None,
                locked: None,
            },
            "gui",
        )
        .expect("update after unlock succeeds");
    assert_eq!(updated.document.layers[0].name, "編集後背景");
}

fn build_psd_v1_raw(
    width: u32,
    height: u32,
    layer_records_and_pixels: &[(String, bool, bool, [u8; 4], bool)],
) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"8BPS");
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&[0u8; 6]);
    out.extend_from_slice(&4u16.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&8u16.to_be_bytes());
    out.extend_from_slice(&3u16.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes()); // color mode data
    out.extend_from_slice(&0u32.to_be_bytes()); // image resources

    let pixel_count = (width as usize) * (height as usize);
    let mut layer_info = Vec::new();
    let count = -(layer_records_and_pixels.len() as i16);
    layer_info.extend_from_slice(&count.to_be_bytes());

    for (_name, hidden, is_divider, _rgba, add_odd_block) in layer_records_and_pixels {
        let (top, left, bottom, right) = if *is_divider {
            (0i32, 0i32, 0i32, 0i32)
        } else {
            (0i32, 0i32, height as i32, width as i32)
        };
        let chan_len = if *is_divider {
            2u32
        } else {
            (2 + pixel_count) as u32
        };
        layer_info.extend_from_slice(&top.to_be_bytes());
        layer_info.extend_from_slice(&left.to_be_bytes());
        layer_info.extend_from_slice(&bottom.to_be_bytes());
        layer_info.extend_from_slice(&right.to_be_bytes());
        layer_info.extend_from_slice(&4u16.to_be_bytes());
        for cid in [-1i16, 0, 1, 2] {
            layer_info.extend_from_slice(&cid.to_be_bytes());
            layer_info.extend_from_slice(&chan_len.to_be_bytes());
        }
        layer_info.extend_from_slice(b"8BIMnorm");
        layer_info.push(255);
        layer_info.push(0);
        layer_info.push(if *hidden { 0x02 } else { 0x00 });
        layer_info.push(0);

        let mut extra = Vec::new();
        extra.extend_from_slice(&0u32.to_be_bytes()); // mask len
        extra.extend_from_slice(&0u32.to_be_bytes()); // blending ranges len
        extra.extend_from_slice(&[0u8, 0, 0, 0]); // empty Pascal name (4-byte padded)

        if *add_odd_block {
            extra.extend_from_slice(b"8BIMtest");
            extra.extend_from_slice(&3u32.to_be_bytes()); // odd length = 3
            extra.extend_from_slice(&[1u8, 2, 3, 0]); // 3 data bytes + 1 padding byte
        }

        let units: Vec<u16> = _name.encode_utf16().collect();
        let luni_raw = 4 + units.len() * 2;
        let luni_padded = (luni_raw + 3) & !3;
        extra.extend_from_slice(b"8BIMluni");
        extra.extend_from_slice(&(luni_padded as u32).to_be_bytes());
        extra.extend_from_slice(&(units.len() as u32).to_be_bytes());
        for u in units {
            extra.extend_from_slice(&u.to_be_bytes());
        }
        extra.resize(extra.len() + (luni_padded - luni_raw), 0);

        if *is_divider {
            extra.extend_from_slice(b"8BIMlsct");
            extra.extend_from_slice(&4u32.to_be_bytes());
            extra.extend_from_slice(&1u32.to_be_bytes());
        }

        layer_info.extend_from_slice(&(extra.len() as u32).to_be_bytes());
        layer_info.extend_from_slice(&extra);
    }

    for (_name, _hidden, is_divider, [r, g, b, a], _) in layer_records_and_pixels {
        for plane_val in [*a, *r, *g, *b] {
            layer_info.extend_from_slice(&0u16.to_be_bytes());
            if !*is_divider {
                layer_info.resize(layer_info.len() + pixel_count, plane_val);
            }
        }
    }
    if layer_info.len() % 2 != 0 {
        layer_info.push(0);
    }

    let mut section = Vec::new();
    section.extend_from_slice(&(layer_info.len() as u32).to_be_bytes());
    section.extend_from_slice(&layer_info);
    section.extend_from_slice(&0u32.to_be_bytes());

    out.extend_from_slice(&(section.len() as u32).to_be_bytes());
    out.extend_from_slice(&section);

    out.extend_from_slice(&0u16.to_be_bytes());
    out.resize(out.len() + pixel_count * 4, 128);
    out
}

#[test]
fn scenario_c_psd_group_divider_trailing_nul_and_dimension_guard() {
    let ws = TempDir::new("psd_qa");
    let (app, pid) = make_app_with_canvas("PSD QA", 4, 4);

    // 1. グループ区切り + 末尾 \0 付き日本語名 + \0 単独名 / "\0 "
    //    （補足: psd クレート 0.3.5 自体は奇数長 8BIM ブロックの偶数パディングをスキップできず
    //      parse 段で失敗するため、本シナリオの E2E 取込では偶数長ブロックを使用する。
    //      `extra_data_is_group_divider` 側は奇数長ブロックの 1 バイトパディング読み飛ばしに対応済み。）
    let psd_bytes = build_psd_v1_raw(
        4,
        4,
        &[
            (
                "背景レイヤー\0".to_string(),
                true,
                false,
                [10, 20, 200, 255],
                false,
            ),
            ("グループ".to_string(), false, true, [0, 0, 0, 0], false),
            ("\0".to_string(), false, false, [220, 40, 40, 255], false),
            ("\0 ".to_string(), true, false, [40, 200, 60, 255], false),
        ],
    );
    let psd_path = ws.path("odd_and_nul.psd");
    fs::write(&psd_path, psd_bytes).expect("write psd");

    let imported = app
        .import_psd(&pid, &s(&psd_path), "gui")
        .expect("import psd with odd block and trailing NUL");
    assert_eq!(
        imported.document.layers.len(),
        3,
        "group divider must not appear as layer"
    );

    assert_eq!(imported.document.layers[0].name, "背景レイヤー");
    assert!(!imported.document.layers[0].visible);
    let img0 = image::open(imported.document.layers[0].source_path.as_deref().unwrap())
        .unwrap()
        .to_rgba8();
    assert_eq!(*img0.get_pixel(0, 0), Rgba([10, 20, 200, 255]));

    assert_eq!(imported.document.layers[1].name, "odd_and_nul Layer 2");
    assert!(imported.document.layers[1].visible);
    let img1 = image::open(imported.document.layers[1].source_path.as_deref().unwrap())
        .unwrap()
        .to_rgba8();
    assert_eq!(*img1.get_pixel(0, 0), Rgba([220, 40, 40, 255]));

    assert_eq!(imported.document.layers[2].name, "odd_and_nul Layer 3");
    assert!(!imported.document.layers[2].visible);

    // 30,000 x 1 の上限ちょうど PSD は正常に読み込める
    let max_ok_bytes = build_psd_v1_raw(
        30_000,
        1,
        &[("境界OK".to_string(), false, false, [10, 20, 30, 255], false)],
    );
    let max_ok_path = ws.path("max_ok_30000x1.psd");
    fs::write(&max_ok_path, max_ok_bytes).expect("write 30000x1 psd");
    let max_imported = app
        .import_psd(&pid, &s(&max_ok_path), "gui")
        .expect("30000x1 PSD must succeed at boundary");
    assert_eq!(max_imported.document.layers.last().unwrap().name, "境界OK");

    // 2. 30,000px を超える幅・高さの PSD はメモリ確保前に寸法上限エラーで拒否
    for (w, h, label) in [
        (16u32, 30_001u32, "too_tall.psd"),
        (30_001u32, 16u32, "too_wide.psd"),
    ] {
        let mut huge_header = Vec::new();
        huge_header.extend_from_slice(b"8BPS");
        huge_header.extend_from_slice(&1u16.to_be_bytes());
        huge_header.extend_from_slice(&[0u8; 6]);
        huge_header.extend_from_slice(&4u16.to_be_bytes());
        huge_header.extend_from_slice(&h.to_be_bytes());
        huge_header.extend_from_slice(&w.to_be_bytes());
        huge_header.extend_from_slice(&8u16.to_be_bytes());
        huge_header.extend_from_slice(&3u16.to_be_bytes());
        huge_header.extend_from_slice(&0u32.to_be_bytes());
        huge_header.extend_from_slice(&0u32.to_be_bytes());
        huge_header.extend_from_slice(&0u32.to_be_bytes());
        huge_header.extend_from_slice(&0u16.to_be_bytes());

        let huge_path = ws.path(label);
        fs::write(&huge_path, huge_header).expect("write huge psd header");
        let err = app
            .import_psd(&pid, &s(&huge_path), "gui")
            .expect_err("30001px PSD must be rejected");
        let msg = err.to_string();
        assert!(
            (msg.contains("30,000") || msg.contains("30000"))
                && (msg.contains("height") || msg.contains("width") || msg.contains("dimension")),
            "expected dimension limit error for {label}, got: {msg}"
        );
    }
}

#[test]
fn scenario_d_save_path_validation_temp_cleanup_and_corrupted_sht_error() {
    let ws = TempDir::new("persist_qa");

    // 1. 不正保存先パスの拒否 / 正当パスの受理
    for bad in [
        "/tmp/proj/",
        "/tmp/proj\\",
        ".sht",
        ".json",
        "/dir/.sht",
        "/dir/.",
        "/dir/..",
        ".",
        "..",
        "bad\0name.sht",
        "/dir/ .sht",
    ] {
        assert!(
            normalize_project_save_path(bad).is_err(),
            "expected invalid save path to be rejected: {bad:?}"
        );
    }
    assert_eq!(
        normalize_project_save_path("/dir/my.proj").unwrap(),
        "/dir/my.proj.sht"
    );
    assert_eq!(
        normalize_project_save_path("/dir/.hidden_proj").unwrap(),
        "/dir/.hidden_proj.sht"
    );
    assert_eq!(
        normalize_project_save_path("/dir/project.json").unwrap(),
        "/dir/project.json"
    );

    // 2. 破損・空 .sht の日本語エラー案内（ProjectFlows 経由）
    let (app, pid) = make_app_with_canvas("保存確認", 64, 64);
    let broken_path = ws.path("broken.sht");
    fs::write(&broken_path, "{\"id\":\"p1\",\"name\":").expect("write truncated sht");
    let err = app
        .project_flows()
        .open_project_from_path(&s(&broken_path))
        .expect_err("broken sht must fail");
    let msg = err.to_string();
    assert!(
        msg.contains("broken.sht") && msg.contains("破損"),
        "expected Japanese recovery error mentioning filename, got: {msg}"
    );

    // 3. 保存失敗時に一時ファイルが残らず、既存 .sht と file_path が変更されない
    let good_path = ws.path("good.sht");
    app.save_project_to_path(&pid, &s(&good_path))
        .expect("initial save");
    let good_before = fs::read_to_string(&good_path).unwrap();
    let target_dir = ws.path("collision_dir.sht");
    fs::create_dir_all(&target_dir).unwrap();
    assert!(app.save_project_to_path(&pid, &s(&target_dir)).is_err());
    assert_eq!(fs::read_to_string(&good_path).unwrap(), good_before);
    let after_fail = app.get_project(&pid).unwrap();
    assert_eq!(
        after_fail.file_path.as_deref(),
        Some(s(&good_path).as_str())
    );

    let leftover: Vec<_> = fs::read_dir(&ws.root)
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().contains("shitateya-tmp"))
        .collect();
    assert!(
        leftover.is_empty(),
        "orphaned tmp files found: {leftover:?}"
    );
}

#[test]
fn scenario_e_collect_dedup_and_uri_nul_guard() {
    let ws = TempDir::new("asset_qa");
    let (app, pid) = make_app_with_canvas("素材重複確認", 64, 64);

    let dir_a = ws.path("dir_a");
    let dir_b = ws.path("dir_b");
    let proj_dir = ws.path("proj");
    fs::create_dir_all(&dir_a).unwrap();
    fs::create_dir_all(&dir_b).unwrap();
    fs::create_dir_all(&proj_dir).unwrap();

    let logo_a = dir_a.join("logo.png");
    let logo_b = dir_b.join("logo.png");
    RgbaImage::from_pixel(8, 8, Rgba([40, 200, 80, 255]))
        .save(&logo_a)
        .unwrap();
    fs::copy(&logo_a, &logo_b).unwrap();

    let logo_a_alt = format!("{}/./logo.png", dir_a.display());
    app.add_layer(
        &pid,
        "ロゴ1".to_string(),
        LayerKind::Image,
        Some(s(&logo_a)),
        "gui",
    )
    .unwrap();
    app.add_layer(
        &pid,
        "ロゴ1別表記".to_string(),
        LayerKind::Image,
        Some(logo_a_alt),
        "gui",
    )
    .unwrap();
    app.add_layer(
        &pid,
        "ロゴ2同一内容".to_string(),
        LayerKind::Image,
        Some(s(&logo_b)),
        "gui",
    )
    .unwrap();

    let proj_file = proj_dir.join("work.sht");
    app.save_project_to_path(&pid, &s(&proj_file)).unwrap();

    let report = app
        .collect_project_assets(&pid, "gui")
        .expect("collect assets");
    let assets_dir = PathBuf::from(&report.assets_dir);
    assert!(assets_dir.join("logo.png").is_file());
    assert!(
        !assets_dir.join("logo_2.png").exists(),
        "identical content must be reused, not duplicated as logo_2.png"
    );
    assert_eq!(report.copied.len(), 1);
    assert_eq!(report.reused.len(), 2);

    let after = app.get_project(&pid).unwrap();
    let expected_target = s(&assets_dir.join("logo.png"));
    for layer in &after.document.layers {
        assert_eq!(layer.source_path.as_deref(), Some(expected_target.as_str()));
    }

    // パーセントデコード後の %00 および生 NUL は拒否
    assert_eq!(safe_relative_companion_subpath("textures/a%00b.png"), None);
    assert_eq!(safe_relative_companion_subpath("textures/a\0b.png"), None);
}
