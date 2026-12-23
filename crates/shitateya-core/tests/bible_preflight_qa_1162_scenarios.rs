//! 利用者シナリオ（Issue #1162）:
//! 正本 `docs/system/scenarios/bible-preflight-qa-1162.md` の全 5 シナリオと 1 対 1 で対応し、
//! `bible_sync.rs` と `preflight.rs` の文字列衛生・数値境界・ハッシュ衝突防止・採番/版番号溢れ防御・
//! 決定性・後方互換 serde 往復を実経路で検証する。

use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::json;
use shitateya_core::features::agent_bridge::domain::{
    run_preflight, PreflightClip, PreflightFontCheck, PreflightIssue, PreflightIssueCode,
    PreflightLayer, PreflightMediaAsset, PreflightProject, PreflightReport, PreflightSeverity,
    PreflightSubtitleCue, PreflightTrack, PreflightTrackKind,
};
use shitateya_core::features::project::domain::bible_sync::{
    compute_entry_revision_hash, compute_proposal_idempotency_key, decide_bible_proposal,
    preview_bible_external_send, propose_bible_change, resolve_effective_bible_context,
    BibleAdoptionScopeKind, BibleAdoptionSnapshot, BibleCastingMode, BibleCastingOverride,
    BibleCastingScopeLevel, BibleCastingSlot, BibleChangeProposal, BibleContextQuery,
    BibleEntryKind, BibleEntryScope, BibleEntrySnapshot, BibleProposalDecision,
    BibleProposalOperation, BibleProposalPayload, BibleProposalStatus, BibleRevisionSnapshot,
    BibleUndoSnapshot, BibleVisibility, DecideBibleProposalRequest, ExternalSendPreviewRequest,
    ProjectBibleDocument, ProposeBibleChangeRequest,
};

fn base_bible_doc() -> ProjectBibleDocument {
    let mut doc = ProjectBibleDocument::new("proj_1162".to_string(), "境界検証作品".to_string());
    doc.scope.series_id = Some("series_a".to_string());
    doc.scope.shared_scope_id = Some("shared_a".to_string());
    doc.scope.episode_id = Some("ep_2".to_string());

    let mut hero = BibleEntrySnapshot {
        entry_id: "entry_aoi".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Series,
        owner_project_id: "proj_1162".to_string(),
        owner_series_id: Some("series_a".to_string()),
        shared_scope_id: Some("shared_a".to_string()),
        title: "アオイ".to_string(),
        disambiguation_tag: "主人公".to_string(),
        summary: "要点\r\n2行目\tタブ".to_string(),
        rules: vec!["左手に青リボン".to_string(), "半袖セーラー".to_string()],
        details: "詳細テキスト".to_string(),
        visibility: BibleVisibility::Public,
        current_version_number: 2,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    hero.recompute_hash();

    let mut internal = BibleEntrySnapshot {
        entry_id: "entry_internal".to_string(),
        kind: BibleEntryKind::WorldRule,
        scope: BibleEntryScope::Project,
        owner_project_id: "proj_1162".to_string(),
        owner_series_id: None,
        shared_scope_id: None,
        title: "内部メモ".to_string(),
        disambiguation_tag: String::new(),
        summary: "社外秘".to_string(),
        rules: Vec::new(),
        details: String::new(),
        visibility: BibleVisibility::Internal,
        current_version_number: 1,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    internal.recompute_hash();

    let mut restricted = BibleEntrySnapshot {
        entry_id: "entry_secret".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Project,
        owner_project_id: "proj_1162".to_string(),
        owner_series_id: None,
        shared_scope_id: None,
        title: "未公開設定".to_string(),
        disambiguation_tag: String::new(),
        summary: "極秘".to_string(),
        rules: Vec::new(),
        details: String::new(),
        visibility: BibleVisibility::Restricted,
        current_version_number: 1,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    restricted.recompute_hash();

    let mut foreign = BibleEntrySnapshot {
        entry_id: "entry_foreign".to_string(),
        kind: BibleEntryKind::Character,
        scope: BibleEntryScope::Project,
        owner_project_id: "other_proj".to_string(),
        owner_series_id: Some("other_series".to_string()),
        shared_scope_id: Some("other_shared".to_string()),
        title: "別作品キャラ".to_string(),
        disambiguation_tag: String::new(),
        summary: String::new(),
        rules: Vec::new(),
        details: String::new(),
        visibility: BibleVisibility::Public,
        current_version_number: 1,
        updated_at_iso: "2026-12-23T00:00:00Z".to_string(),
        revision_hash: String::new(),
    };
    foreign.recompute_hash();

    doc.entries = vec![hero, internal, restricted, foreign];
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
            summary: "冬服仕様".to_string(),
            rules: vec!["紺ブレザー".to_string()],
            details: String::new(),
            visibility: BibleVisibility::Public,
        },
        BibleRevisionSnapshot {
            version_id: "entry_aoi_v2".to_string(),
            entry_id: "entry_aoi".to_string(),
            version_number: 2,
            label: "v2".to_string(),
            change_reason: "夏服改訂".to_string(),
            created_at_iso: "2026-12-22T00:00:00Z".to_string(),
            title: "アオイ".to_string(),
            disambiguation_tag: "主人公".to_string(),
            summary: "夏服仕様".to_string(),
            rules: vec!["左手に青リボン".to_string(), "半袖セーラー".to_string()],
            details: String::new(),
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
            reason: "第1話固定".to_string(),
        },
        BibleAdoptionSnapshot {
            entry_id: "entry_aoi".to_string(),
            scope_kind: BibleAdoptionScopeKind::Episode,
            scope_id: "ep_2".to_string(),
            adopted_version_number: 2,
            adopted_version_id: "entry_aoi_v2".to_string(),
            pinned: false,
            approved: false,
            reason: "第2話".to_string(),
        },
    ];
    doc.casting_overrides = vec![BibleCastingOverride {
        scope_kind: BibleCastingScopeLevel::Cut,
        scope_id: "cut_01".to_string(),
        slot: BibleCastingSlot::Costume,
        mode: BibleCastingMode::Set,
        value: "幼少期ワンピース".to_string(),
        reason: "回想".to_string(),
        entry_id: Some("entry_aoi".to_string()),
    }];
    doc
}

fn minimal_preflight_video(
    clip: PreflightClip,
    pool: Vec<PreflightMediaAsset>,
) -> PreflightProject {
    PreflightProject {
        id: "proj_pf_1162".to_string(),
        name: "Preflight QA 1162".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool: pool,
        layers: Vec::new(),
        tracks: vec![PreflightTrack {
            id: "v1".to_string(),
            name: "Video".to_string(),
            kind: PreflightTrackKind::Video,
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            clips: vec![clip],
            subtitle_cues: Vec::new(),
        }],
    }
}

/// シナリオ 1: 設定資料同期の文字列衛生・空白正規化・別作品隔離
#[test]
fn scenario_1_bible_string_hygiene_whitespace_and_isolation() {
    // 1.1 is_visible_to_project: 空/半角空白/全角空白の project_id は混入拒否し、前後空白付き共有IDは一致判定
    let mut empty_owner = base_bible_doc().entries.remove(0);
    empty_owner.scope = BibleEntryScope::Project;
    empty_owner.owner_project_id = "  \u{3000} ".to_string();
    let mut empty_scope = base_bible_doc().scope;
    empty_scope.project_id = String::new();
    assert!(
        !empty_owner.is_visible_to_project(&empty_scope),
        "blank owner_project_id and blank active project_id must never match"
    );

    let mut padded_series_entry = base_bible_doc().entries.remove(0);
    padded_series_entry.owner_project_id = "other_project".to_string();
    padded_series_entry.scope = BibleEntryScope::Series;
    padded_series_entry.shared_scope_id = Some("\u{3000} shared_a \u{3000}".to_string());
    padded_series_entry.owner_series_id = Some("  series_x ".to_string());
    let mut active_scope = base_bible_doc().scope;
    active_scope.shared_scope_id = Some("shared_a".to_string());
    assert!(padded_series_entry.is_visible_to_project(&active_scope));

    padded_series_entry.shared_scope_id = Some("   ".to_string());
    padded_series_entry.owner_series_id = Some(" series_a\u{3000}".to_string());
    active_scope.shared_scope_id = Some("   ".to_string());
    active_scope.series_id = Some("series_a".to_string());
    assert!(padded_series_entry.is_visible_to_project(&active_scope));

    // 1.2 ProjectBibleDocument::validate: 空白違い重複ID・0版・制御文字・行区切り・BOM を拒否し、長文/CRLF/絵文字を通過
    let valid_doc = base_bible_doc();
    valid_doc.validate().expect("baseline doc must validate");

    // 正常な長文（10,000 文字超）・CRLF・タブ・絵文字は通過
    let mut long_ok = base_bible_doc();
    long_ok.entries[0].summary = format!("{}🎬\r\n終端\tOK", "あ".repeat(10_050));
    long_ok.entries[0].details = "詳細\n改行\r\nOK".to_string();
    long_ok.entries[0].rules = vec!["規則\t1\n継続".to_string()];
    long_ok
        .validate()
        .expect("long valid multiline text must pass");

    // 重複 entry_id (空白差)
    let mut dup_entry = base_bible_doc();
    let mut e2 = dup_entry.entries[0].clone();
    e2.entry_id = " entry_aoi ".to_string();
    dup_entry.entries.push(e2);
    assert!(dup_entry.validate().is_err());

    // 重複 proposal_id (全角空白差)
    let mut dup_prop = base_bible_doc();
    let p_base = BibleChangeProposal {
        proposal_id: "prop_1".to_string(),
        idempotency_key: "k1".to_string(),
        operation: BibleProposalOperation::CreateEntry,
        target_entry_id: None,
        target_scope_kind: None,
        target_scope_id: None,
        base_revision_hash: None,
        payload: BibleProposalPayload::default(),
        reason: String::new(),
        source_label: String::new(),
        status: BibleProposalStatus::Pending,
        diff_fields: Vec::new(),
        conflict_fields: Vec::new(),
        conflict_detail: None,
        decision_note: None,
        undo_snapshot: None,
        created_at_iso: String::new(),
        resolved_at_iso: None,
    };
    let mut p_dup = p_base.clone();
    p_dup.proposal_id = "\u{3000}prop_1\u{3000}".to_string();
    dup_prop.proposals = vec![p_base, p_dup];
    assert!(dup_prop.validate().is_err());

    // 重複 revision.version_id & version_number == 0 & entry.current_version_number == 0
    let mut dup_rev = base_bible_doc();
    let r_dup = dup_rev.revisions[0].clone();
    dup_rev.revisions.push(r_dup);
    assert!(dup_rev.validate().is_err());

    let mut zero_rev = base_bible_doc();
    zero_rev.revisions[0].version_number = 0;
    assert!(zero_rev.validate().is_err());

    let mut zero_entry_ver = base_bible_doc();
    zero_entry_ver.entries[0].current_version_number = 0;
    assert!(zero_entry_ver.validate().is_err());

    // 単一行項目への制御文字・\u{2028}/\u{2029}/\u{feff} 拒否
    for bad in [
        "a\0b",
        "a\x07b",
        "a\nb",
        "a\rb",
        "a\tb",
        "a\x7fb",
        "a\u{2028}b",
        "a\u{2029}b",
        "\u{feff}abc",
    ] {
        let mut d = base_bible_doc();
        d.scope.project_id = bad.to_string();
        assert!(
            d.validate().is_err(),
            "scope.project_id must reject {bad:?}"
        );

        let mut d = base_bible_doc();
        d.scope.series_id = Some(bad.to_string());
        assert!(d.validate().is_err(), "scope.series_id must reject {bad:?}");

        let mut d = base_bible_doc();
        d.entries[0].title = bad.to_string();
        assert!(d.validate().is_err(), "entry.title must reject {bad:?}");

        let mut d = base_bible_doc();
        d.entries[0].disambiguation_tag = bad.to_string();
        assert!(
            d.validate().is_err(),
            "entry.disambiguation_tag must reject {bad:?}"
        );

        let mut d = base_bible_doc();
        d.revisions[0].version_id = bad.to_string();
        assert!(
            d.validate().is_err(),
            "revision.version_id must reject {bad:?}"
        );
    }

    // 複数行項目への改行・タブ以外制御文字および \u{2028}/\u{2029} 拒否
    for bad in [
        "a\0b",
        "a\x07b",
        "a\x1bb",
        "a\x7fb",
        "a\u{2028}b",
        "a\u{2029}b",
    ] {
        let mut d = base_bible_doc();
        d.entries[0].summary = bad.to_string();
        assert!(d.validate().is_err(), "entry.summary must reject {bad:?}");

        let mut d = base_bible_doc();
        d.entries[0].details = bad.to_string();
        assert!(d.validate().is_err(), "entry.details must reject {bad:?}");

        let mut d = base_bible_doc();
        d.entries[0].rules = vec![bad.to_string()];
        assert!(d.validate().is_err(), "entry.rules must reject {bad:?}");
    }

    // 1.3 propose_bible_change のトリム一貫性・偽差分防止・不正制御文字・空値拒否
    let mut doc = base_bible_doc();
    let create_out = propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: Some(" key_create_trim ".to_string()),
            payload: BibleProposalPayload {
                title: Some("\u{3000} 新キャラ \u{3000}".to_string()),
                ..Default::default()
            },
            reason: "登録".to_string(),
            source_label: "CLI".to_string(),
            now_iso: "2026-12-23T01:00:00Z".to_string(),
        },
    )
    .expect("create with padded title");
    assert_eq!(create_out.proposal.diff_fields[0].after, "新キャラ");
    assert_eq!(create_out.proposal.idempotency_key, "key_create_trim");
    // 同じキーの前後空白違いで重複排除
    let create_dup = propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: Some("key_create_trim".to_string()),
            payload: BibleProposalPayload {
                title: Some("新キャラ".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: "CLI".to_string(),
            now_iso: String::new(),
        },
    )
    .expect("dedup trimmed key");
    assert!(create_dup.deduplicated);
    assert_eq!(
        create_dup.proposal.proposal_id,
        create_out.proposal.proposal_id
    );

    let applied_create = decide_bible_proposal(
        &mut doc,
        DecideBibleProposalRequest {
            proposal_id: create_out.proposal.proposal_id,
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: "2026-12-23T01:01:00Z".to_string(),
        },
    )
    .expect("apply trimmed create");
    let new_eid = applied_create
        .undo_snapshot
        .unwrap()
        .created_entry_id
        .unwrap();
    let created_entry = doc.entries.iter().find(|e| e.entry_id == new_eid).unwrap();
    let created_rev = doc
        .revisions
        .iter()
        .find(|r| r.entry_id == new_eid)
        .unwrap();
    assert_eq!(created_entry.title, "新キャラ");
    assert_eq!(created_rev.title, "新キャラ");

    // UpdateEntry: 空白のみ title は拒否・同名の前後空白付きは偽差分なし・別名トリムして Apply まで成功
    for bad_title in ["", "   \u{3000} "] {
        assert!(propose_bible_change(
            &mut doc,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::UpdateEntry,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: None,
                payload: BibleProposalPayload {
                    title: Some(bad_title.to_string()),
                    ..Default::default()
                },
                reason: String::new(),
                source_label: String::new(),
                now_iso: String::new(),
            },
        )
        .is_err());
    }
    let live_hash = compute_entry_revision_hash(&doc.entries[0]);
    let same_name_prop = propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some(" entry_aoi ".to_string()),
            target_scope_kind: None,
            target_scope_id: Some(" ep_2 ".to_string()),
            base_revision_hash: Some(format!(" {live_hash} ")),
            idempotency_key: None,
            payload: BibleProposalPayload {
                title: Some(" アオイ ".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .expect("same title with spaces");
    assert!(
        same_name_prop.proposal.diff_fields.is_empty(),
        "padded identical title must not emit fake diff"
    );
    assert_eq!(
        same_name_prop.proposal.target_entry_id.as_deref(),
        Some("entry_aoi")
    );
    assert_eq!(
        same_name_prop.proposal.target_scope_id.as_deref(),
        Some("ep_2")
    );
    assert_eq!(
        same_name_prop.proposal.base_revision_hash.as_deref(),
        Some(live_hash.as_str())
    );
    // 自動冪等キーも空白差を吸収して重複排除（実呼び出しで確認）
    let key_trimmed = compute_proposal_idempotency_key(&ProposeBibleChangeRequest {
        operation: BibleProposalOperation::UpdateEntry,
        target_entry_id: Some("entry_aoi".to_string()),
        target_scope_kind: None,
        target_scope_id: Some("ep_2".to_string()),
        base_revision_hash: None,
        idempotency_key: None,
        payload: BibleProposalPayload {
            title: Some("アオイ".to_string()),
            ..Default::default()
        },
        reason: String::new(),
        source_label: String::new(),
        now_iso: String::new(),
    });
    assert_eq!(same_name_prop.proposal.idempotency_key, key_trimmed);
    let same_name_dup = propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: None,
            target_scope_id: Some("ep_2".to_string()),
            base_revision_hash: None,
            idempotency_key: None,
            payload: BibleProposalPayload {
                title: Some("アオイ".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .expect("auto idempotency key dedup with trimmed args");
    assert!(same_name_dup.deduplicated);
    assert_eq!(
        same_name_dup.proposal.proposal_id,
        same_name_prop.proposal.proposal_id
    );

    // 空白付き別名更新 → Apply まで一貫成功
    let rename_prop = propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some(" entry_aoi ".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: Some(format!(" {live_hash} ")),
            idempotency_key: Some("idem_rename_trimmed".to_string()),
            payload: BibleProposalPayload {
                title: Some("\u{3000}アオイ改\u{3000}".to_string()),
                ..Default::default()
            },
            reason: "改名".to_string(),
            source_label: "CLI".to_string(),
            now_iso: "2026-12-23T01:02:00Z".to_string(),
        },
    )
    .expect("propose rename");
    let rename_applied = decide_bible_proposal(
        &mut doc,
        DecideBibleProposalRequest {
            proposal_id: format!(" {} ", rename_prop.proposal.proposal_id),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: "2026-12-23T01:03:00Z".to_string(),
        },
    )
    .expect("apply rename with padded proposal_id");
    assert_eq!(rename_applied.status, BibleProposalStatus::Applied);
    assert_eq!(doc.entries[0].title, "アオイ改");

    // 空白のみ base_revision_hash / target_entry_id 拒否
    assert!(propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: Some("   ".to_string()),
            idempotency_key: None,
            payload: BibleProposalPayload {
                summary: Some("x".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .is_err());
    assert!(propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("   ".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: None,
            payload: BibleProposalPayload::default(),
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .is_err());

    // AddCastingOverride: Set で空/空白のみ拒否、Exclude で None 受理
    for empty_val in [None, Some(String::new()), Some("  \u{3000} ".to_string())] {
        assert!(propose_bible_change(
            &mut doc,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::AddCastingOverride,
                target_entry_id: Some("entry_aoi".to_string()),
                target_scope_kind: Some(BibleCastingScopeLevel::Cut),
                target_scope_id: Some("cut_99".to_string()),
                base_revision_hash: None,
                idempotency_key: None,
                payload: BibleProposalPayload {
                    casting_slot: Some(BibleCastingSlot::Prop),
                    casting_mode: Some(BibleCastingMode::Set),
                    casting_value: empty_val,
                    ..Default::default()
                },
                reason: String::new(),
                source_label: String::new(),
                now_iso: String::new(),
            },
        )
        .is_err());
    }
    let excl = propose_bible_change(
        &mut doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::AddCastingOverride,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: Some(BibleCastingScopeLevel::Cut),
            target_scope_id: Some("cut_99".to_string()),
            base_revision_hash: None,
            idempotency_key: Some("idem_excl_ok".to_string()),
            payload: BibleProposalPayload {
                casting_slot: Some(BibleCastingSlot::Prop),
                casting_mode: Some(BibleCastingMode::Exclude),
                casting_value: None,
                ..Default::default()
            },
            reason: "不要".to_string(),
            source_label: "CLI".to_string(),
            now_iso: String::new(),
        },
    )
    .expect("Exclude without casting_value must succeed");
    assert_eq!(excl.proposal.status, BibleProposalStatus::Pending);

    // 制御文字・\u{2028}/\u{2029}/\u{feff} 拒否 (単一行・複数行)
    for op_bad in [
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: Some("bad\u{2028}key".to_string()),
            payload: BibleProposalPayload {
                title: Some("ok".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: None,
            payload: BibleProposalPayload {
                title: Some("\u{feff}bad".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: None,
            payload: BibleProposalPayload {
                title: Some("ok".to_string()),
                summary: Some("bad\x07summary".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: None,
            payload: BibleProposalPayload {
                title: Some("ok".to_string()),
                ..Default::default()
            },
            reason: "bad\u{2029}reason".to_string(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    ] {
        assert!(propose_bible_change(&mut doc, op_bad).is_err());
    }

    // 1.4 resolve_effective_bible_context: 空白 episode_id フォールバックと前後空白付き adoption/revision/cut/scene/entry 解決
    // current_version_number (2) と異なる v1「冬服仕様」を採用する ep_1 を用い、既定版フォールバックによる偽グリーンを防止
    let mut ctx_doc = base_bible_doc();
    ctx_doc.scope.episode_id = Some("ep_1".to_string());
    ctx_doc.adoptions[0].scope_id = " ep_1 ".to_string();
    ctx_doc.adoptions[0].entry_id = " entry_aoi ".to_string();
    ctx_doc.revisions[0].entry_id = " entry_aoi ".to_string();
    ctx_doc.casting_overrides[0].scope_id = " cut_01 ".to_string();
    ctx_doc.casting_overrides[0].entry_id = Some(" entry_aoi ".to_string());
    let resolved = resolve_effective_bible_context(
        &ctx_doc,
        &BibleContextQuery {
            episode_id: Some("   \u{3000} ".to_string()),
            scene_id: Some("   ".to_string()),
            cut_id: Some(" cut_01 ".to_string()),
            include_internal: false,
        },
    );
    assert_eq!(resolved.episode_id.as_deref(), Some("ep_1"));
    assert_eq!(resolved.scene_id, None);
    assert_eq!(resolved.cut_id.as_deref(), Some("cut_01"));
    assert_eq!(resolved.entries[0].adopted_version_number, 1);
    assert_eq!(resolved.entries[0].adoption_source_kind, "各話");
    assert_eq!(resolved.entries[0].adopted_version_id, "entry_aoi_v1");
    assert_eq!(resolved.entries[0].summary, "冬服仕様");
    let costume = resolved
        .casting
        .iter()
        .find(|s| s.slot == BibleCastingSlot::Costume)
        .unwrap();
    assert_eq!(costume.status, "override");
    assert_eq!(costume.value.as_deref(), Some("幼少期ワンピース"));
}

/// シナリオ 2: ハッシュ衝突防止・採番/版番号溢れ防御・競合/権限/Undo/Apply ガード
#[test]
fn scenario_2_bible_hash_collision_overflow_and_apply_undo_guards() {
    // 2.1 rules 改行ハッシュ衝突防止＋既存通常ハッシュ互換
    let mut e_split = base_bible_doc().entries.remove(0);
    e_split.rules = vec!["a".to_string(), "b".to_string()];
    let h_split = compute_entry_revision_hash(&e_split);
    // 改行なし rules は旧来の rules.join("\n") ベース FNV-1a ハッシュ値と完全一致すること
    let legacy_expected_hash = {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        let parts = [
            e_split.entry_id.as_str(),
            e_split.title.as_str(),
            e_split.disambiguation_tag.as_str(),
            e_split.summary.as_str(),
            "a\nb",
            e_split.details.as_str(),
            "public",
            "2",
        ];
        for part in parts {
            for b in part.as_bytes() {
                h ^= u64::from(*b);
                h = h.wrapping_mul(0x0100_0000_01b3);
            }
            h ^= 0xff;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        format!("{h:016x}")
    };
    assert_eq!(
        h_split, legacy_expected_hash,
        "rules without newlines must keep exact legacy FNV-1a hash"
    );

    let mut e_joined = e_split.clone();
    e_joined.rules = vec!["a\nb".to_string()];
    let h_joined = compute_entry_revision_hash(&e_joined);
    assert_ne!(
        h_split, h_joined,
        "rules [\"a\", \"b\"] and [\"a\\nb\"] must produce distinct hashes"
    );

    let mut e_nl1 = e_split.clone();
    e_nl1.rules = vec!["a\n".to_string(), "b".to_string()];
    let mut e_nl2 = e_split.clone();
    e_nl2.rules = vec!["a".to_string(), "\nb".to_string()];
    assert_ne!(
        compute_entry_revision_hash(&e_nl1),
        compute_entry_revision_hash(&e_nl2)
    );

    // 実際に UpdateEntry 提案が人手の ["a\nb"] 変更を Conflicted として検出すること
    let mut conflict_doc = base_bible_doc();
    conflict_doc.entries[0].rules = vec!["a\nb".to_string()];
    let conflict_out = propose_bible_change(
        &mut conflict_doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: Some(h_split),
            idempotency_key: Some("idem_nl_conflict".to_string()),
            payload: BibleProposalPayload {
                summary: Some("衝突確認".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .expect("conflict proposal");
    assert_eq!(
        conflict_out.proposal.status,
        BibleProposalStatus::Conflicted
    );

    // 2.2 & 2.3 遅れた next_entry_seq / next_proposal_seq でも重複なく採番
    let mut seq_doc = base_bible_doc();
    seq_doc.entries.push(BibleEntrySnapshot {
        entry_id: "entry_1".to_string(),
        kind: BibleEntryKind::Prop,
        scope: BibleEntryScope::Project,
        owner_project_id: "proj_1162".to_string(),
        owner_series_id: None,
        shared_scope_id: None,
        title: "既存1".to_string(),
        disambiguation_tag: String::new(),
        summary: String::new(),
        rules: Vec::new(),
        details: String::new(),
        visibility: BibleVisibility::Public,
        current_version_number: 1,
        updated_at_iso: String::new(),
        revision_hash: String::new(),
    });
    seq_doc.entries.push(BibleEntrySnapshot {
        entry_id: "entry_2".to_string(),
        kind: BibleEntryKind::Prop,
        scope: BibleEntryScope::Project,
        owner_project_id: "proj_1162".to_string(),
        owner_series_id: None,
        shared_scope_id: None,
        title: "既存2".to_string(),
        disambiguation_tag: String::new(),
        summary: String::new(),
        rules: Vec::new(),
        details: String::new(),
        visibility: BibleVisibility::Public,
        current_version_number: 1,
        updated_at_iso: String::new(),
        revision_hash: String::new(),
    });
    seq_doc.revisions.push(BibleRevisionSnapshot {
        version_id: "entry_3_v1".to_string(),
        entry_id: "entry_3".to_string(),
        version_number: 1,
        label: "v1".to_string(),
        change_reason: String::new(),
        created_at_iso: String::new(),
        title: "孤児版".to_string(),
        disambiguation_tag: String::new(),
        summary: String::new(),
        rules: Vec::new(),
        details: String::new(),
        visibility: BibleVisibility::Public,
    });
    seq_doc.proposals = ["prop_1", "prop_2"]
        .into_iter()
        .map(|pid| BibleChangeProposal {
            proposal_id: pid.to_string(),
            idempotency_key: format!("old_{pid}"),
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            payload: BibleProposalPayload {
                title: Some("旧提案".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            status: BibleProposalStatus::Rejected,
            diff_fields: Vec::new(),
            conflict_fields: Vec::new(),
            conflict_detail: None,
            decision_note: None,
            undo_snapshot: None,
            created_at_iso: String::new(),
            resolved_at_iso: None,
        })
        .collect();
    seq_doc.next_entry_seq = 1;
    seq_doc.next_proposal_seq = 1;

    let new_prop = propose_bible_change(
        &mut seq_doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: Some("idem_seq_skip".to_string()),
            payload: BibleProposalPayload {
                title: Some("新規4".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .expect("propose skipping existing prop_1/prop_2");
    assert_eq!(new_prop.proposal.proposal_id, "prop_3");

    let applied_seq = decide_bible_proposal(
        &mut seq_doc,
        DecideBibleProposalRequest {
            proposal_id: new_prop.proposal.proposal_id,
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("apply skipping existing entry_1/2/3");
    assert_eq!(
        applied_seq
            .undo_snapshot
            .unwrap()
            .created_entry_id
            .as_deref(),
        Some("entry_4")
    );
    seq_doc
        .validate()
        .expect("doc must remain valid after seq skip");

    // 2.4 u64::MAX / u32::MAX オーバーフロー拒否と非破壊確認
    let mut ovf_doc = base_bible_doc();
    ovf_doc.next_proposal_seq = u64::MAX;
    ovf_doc.proposals.push(BibleChangeProposal {
        proposal_id: format!("prop_{}", u64::MAX),
        idempotency_key: "max_prop".to_string(),
        operation: BibleProposalOperation::CreateEntry,
        target_entry_id: None,
        target_scope_kind: None,
        target_scope_id: None,
        base_revision_hash: None,
        payload: BibleProposalPayload::default(),
        reason: String::new(),
        source_label: String::new(),
        status: BibleProposalStatus::Rejected,
        diff_fields: Vec::new(),
        conflict_fields: Vec::new(),
        conflict_detail: None,
        decision_note: None,
        undo_snapshot: None,
        created_at_iso: String::new(),
        resolved_at_iso: None,
    });
    assert!(propose_bible_change(
        &mut ovf_doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: Some("idem_prop_ovf".to_string()),
            payload: BibleProposalPayload {
                title: Some("溢れテスト".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .is_err());

    ovf_doc.next_entry_seq = u64::MAX;
    ovf_doc.entries[0].entry_id = format!("entry_{}", u64::MAX);
    ovf_doc.proposals.push(BibleChangeProposal {
        proposal_id: "prop_create_ovf".to_string(),
        idempotency_key: "k_ovf_e".to_string(),
        operation: BibleProposalOperation::CreateEntry,
        target_entry_id: None,
        target_scope_kind: None,
        target_scope_id: None,
        base_revision_hash: None,
        payload: BibleProposalPayload {
            title: Some("溢れ作成".to_string()),
            ..Default::default()
        },
        reason: String::new(),
        source_label: String::new(),
        status: BibleProposalStatus::Pending,
        diff_fields: Vec::new(),
        conflict_fields: Vec::new(),
        conflict_detail: None,
        decision_note: None,
        undo_snapshot: None,
        created_at_iso: String::new(),
        resolved_at_iso: None,
    });
    let entries_len_before = ovf_doc.entries.len();
    assert!(decide_bible_proposal(
        &mut ovf_doc,
        DecideBibleProposalRequest {
            proposal_id: "prop_create_ovf".to_string(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .is_err());
    assert_eq!(ovf_doc.entries.len(), entries_len_before);

    let mut ver_ovf_doc = base_bible_doc();
    ver_ovf_doc.entries[0].current_version_number = u32::MAX;
    ver_ovf_doc.entries[0].recompute_hash();
    let max_ver_prop = propose_bible_change(
        &mut ver_ovf_doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            idempotency_key: Some("idem_ver_ovf".to_string()),
            payload: BibleProposalPayload {
                summary: Some("上限越え".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .expect("propose on max version");
    let revs_before = ver_ovf_doc.revisions.len();
    assert!(decide_bible_proposal(
        &mut ver_ovf_doc,
        DecideBibleProposalRequest {
            proposal_id: max_ver_prop.proposal.proposal_id,
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .is_err());
    assert_eq!(ver_ovf_doc.entries[0].current_version_number, u32::MAX);
    assert_eq!(ver_ovf_doc.revisions.len(), revs_before);

    // 2.5 RebaseAccept が別作品へ変更された設定資料を拒否
    let mut rebase_doc = base_bible_doc();
    let conflicted = propose_bible_change(
        &mut rebase_doc,
        ProposeBibleChangeRequest {
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("entry_internal".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: Some("stale_hash".to_string()),
            idempotency_key: Some("idem_rebase_cross".to_string()),
            payload: BibleProposalPayload {
                summary: Some("変更".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            now_iso: String::new(),
        },
    )
    .expect("propose conflicted");
    assert_eq!(conflicted.proposal.status, BibleProposalStatus::Conflicted);
    rebase_doc.entries[1].owner_project_id = "other_project_now".to_string();
    assert!(decide_bible_proposal(
        &mut rebase_doc,
        DecideBibleProposalRequest {
            proposal_id: conflicted.proposal.proposal_id,
            decision: BibleProposalDecision::RebaseAccept,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .is_err());

    // 2.6 不正接尾辞 ("entry_1_v+2" / "entry_1_v0") かつ applied_entry_version/hash ともに None の Undo を fail-closed 拒否
    for bad_rev_id in ["entry_aoi_v+2", "entry_aoi_v0"] {
        let mut undo_doc = base_bible_doc();
        undo_doc.entries[0].current_version_number = 3;
        undo_doc.entries[0].summary = "後続編集v3".to_string();
        let mut prev_entry = undo_doc.entries[0].clone();
        prev_entry.current_version_number = 1;
        prev_entry.summary = "旧v1".to_string();
        undo_doc.proposals.push(BibleChangeProposal {
            proposal_id: "prop_legacy_undo".to_string(),
            idempotency_key: "k_legacy".to_string(),
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            payload: BibleProposalPayload::default(),
            reason: String::new(),
            source_label: String::new(),
            status: BibleProposalStatus::Applied,
            diff_fields: Vec::new(),
            conflict_fields: Vec::new(),
            conflict_detail: None,
            decision_note: None,
            undo_snapshot: Some(BibleUndoSnapshot {
                created_entry_id: None,
                created_revision_id: Some(bad_rev_id.to_string()),
                previous_entry: Some(prev_entry),
                previous_adoption: None,
                previous_override: None,
                added_override_key: None,
                added_adoption_key: None,
                applied_entry_version: None,
                applied_entry_hash: None,
                applied_adoption: None,
                applied_override: None,
            }),
            created_at_iso: String::new(),
            resolved_at_iso: None,
        });
        assert!(
            decide_bible_proposal(
                &mut undo_doc,
                DecideBibleProposalRequest {
                    proposal_id: "prop_legacy_undo".to_string(),
                    decision: BibleProposalDecision::Undo,
                    note: String::new(),
                    allow_unpin: false,
                    now_iso: String::new(),
                },
            )
            .is_err(),
            "fail-closed expected for {bad_rev_id}"
        );
        assert_eq!(undo_doc.entries[0].current_version_number, 3);
        assert_eq!(undo_doc.entries[0].summary, "後続編集v3");
    }

    // 2.7 手動構築提案の Apply 時検証（空白 title / 未トリム title / AddCastingOverride 空値 / 制御文字）
    let mut manual_doc = base_bible_doc();
    let cases = [
        BibleChangeProposal {
            proposal_id: "p_blank_title".to_string(),
            idempotency_key: "k1".to_string(),
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            payload: BibleProposalPayload {
                title: Some("   ".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            status: BibleProposalStatus::Pending,
            diff_fields: Vec::new(),
            conflict_fields: Vec::new(),
            conflict_detail: None,
            decision_note: None,
            undo_snapshot: None,
            created_at_iso: String::new(),
            resolved_at_iso: None,
        },
        BibleChangeProposal {
            proposal_id: "p_empty_ov".to_string(),
            idempotency_key: "k2".to_string(),
            operation: BibleProposalOperation::AddCastingOverride,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: Some(BibleCastingScopeLevel::Cut),
            target_scope_id: Some("cut_1".to_string()),
            base_revision_hash: None,
            payload: BibleProposalPayload {
                casting_slot: Some(BibleCastingSlot::Costume),
                casting_mode: Some(BibleCastingMode::Set),
                casting_value: Some("  ".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            status: BibleProposalStatus::Pending,
            diff_fields: Vec::new(),
            conflict_fields: Vec::new(),
            conflict_detail: None,
            decision_note: None,
            undo_snapshot: None,
            created_at_iso: String::new(),
            resolved_at_iso: None,
        },
        BibleChangeProposal {
            proposal_id: "p_ctrl_payload".to_string(),
            idempotency_key: "k3".to_string(),
            operation: BibleProposalOperation::CreateEntry,
            target_entry_id: None,
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            payload: BibleProposalPayload {
                title: Some("正常名".to_string()),
                details: Some("bad\x07details".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            status: BibleProposalStatus::Pending,
            diff_fields: Vec::new(),
            conflict_fields: Vec::new(),
            conflict_detail: None,
            decision_note: None,
            undo_snapshot: None,
            created_at_iso: String::new(),
            resolved_at_iso: None,
        },
        BibleChangeProposal {
            proposal_id: "p_bom_title".to_string(),
            idempotency_key: "k4".to_string(),
            operation: BibleProposalOperation::UpdateEntry,
            target_entry_id: Some("entry_aoi".to_string()),
            target_scope_kind: None,
            target_scope_id: None,
            base_revision_hash: None,
            payload: BibleProposalPayload {
                title: Some("\u{feff}アオイ".to_string()),
                ..Default::default()
            },
            reason: String::new(),
            source_label: String::new(),
            status: BibleProposalStatus::Pending,
            diff_fields: Vec::new(),
            conflict_fields: Vec::new(),
            conflict_detail: None,
            decision_note: None,
            undo_snapshot: None,
            created_at_iso: String::new(),
            resolved_at_iso: None,
        },
    ];
    for p in cases {
        let pid = p.proposal_id.clone();
        manual_doc.proposals.push(p);
        assert!(
            decide_bible_proposal(
                &mut manual_doc,
                DecideBibleProposalRequest {
                    proposal_id: pid.clone(),
                    decision: BibleProposalDecision::Apply,
                    note: String::new(),
                    allow_unpin: false,
                    now_iso: String::new(),
                },
            )
            .is_err(),
            "manual Apply must reject {pid}"
        );
    }

    // decide_bible_proposal(Apply) での note / now_iso 衛生拒否
    manual_doc.proposals.push(BibleChangeProposal {
        proposal_id: "p_note_hygiene".to_string(),
        idempotency_key: "k_note_h".to_string(),
        operation: BibleProposalOperation::CreateEntry,
        target_entry_id: None,
        target_scope_kind: None,
        target_scope_id: None,
        base_revision_hash: None,
        payload: BibleProposalPayload {
            title: Some("正常タイトル".to_string()),
            ..Default::default()
        },
        reason: String::new(),
        source_label: String::new(),
        status: BibleProposalStatus::Pending,
        diff_fields: Vec::new(),
        conflict_fields: Vec::new(),
        conflict_detail: None,
        decision_note: None,
        undo_snapshot: None,
        created_at_iso: String::new(),
        resolved_at_iso: None,
    });
    assert!(decide_bible_proposal(
        &mut manual_doc,
        DecideBibleProposalRequest {
            proposal_id: "p_note_hygiene".to_string(),
            decision: BibleProposalDecision::Apply,
            note: "bad\x07note".to_string(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .is_err());
    assert!(decide_bible_proposal(
        &mut manual_doc,
        DecideBibleProposalRequest {
            proposal_id: "p_note_hygiene".to_string(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: "2026-12-23\u{2028}T00:00:00Z".to_string(),
        },
    )
    .is_err());

    // 未トリム title の手動提案は Apply 時にトリム保存される
    manual_doc.proposals.push(BibleChangeProposal {
        proposal_id: "p_trim_manual".to_string(),
        idempotency_key: "k_trim_m".to_string(),
        operation: BibleProposalOperation::CreateEntry,
        target_entry_id: None,
        target_scope_kind: None,
        target_scope_id: None,
        base_revision_hash: None,
        payload: BibleProposalPayload {
            title: Some("\u{3000}手動トリム\u{3000}".to_string()),
            ..Default::default()
        },
        reason: String::new(),
        source_label: String::new(),
        status: BibleProposalStatus::Pending,
        diff_fields: Vec::new(),
        conflict_fields: Vec::new(),
        conflict_detail: None,
        decision_note: None,
        undo_snapshot: None,
        created_at_iso: String::new(),
        resolved_at_iso: None,
    });
    let applied_manual = decide_bible_proposal(
        &mut manual_doc,
        DecideBibleProposalRequest {
            proposal_id: "p_trim_manual".to_string(),
            decision: BibleProposalDecision::Apply,
            note: String::new(),
            allow_unpin: false,
            now_iso: String::new(),
        },
    )
    .expect("manual padded title should trim and apply");
    let mid = applied_manual
        .undo_snapshot
        .unwrap()
        .created_entry_id
        .unwrap();
    assert_eq!(
        manual_doc
            .entries
            .iter()
            .find(|e| e.entry_id == mid)
            .unwrap()
            .title,
        "手動トリム"
    );
}

/// シナリオ 3: 外部送信見積もりの選択検証・未存在ID通知・後方互換 serde 往復
#[test]
fn scenario_3_bible_external_send_and_legacy_serde_roundtrip() {
    // current_version_number (2) と異なる ep_1 (v1「冬服仕様」) を空白付き ID で設定し、
    // episode_id フォールバックや revision/adoption 空白照合の偽グリーンを防止
    let mut doc = base_bible_doc();
    doc.scope.episode_id = Some("ep_1".to_string());
    doc.adoptions[0].scope_id = " ep_1 ".to_string();
    doc.adoptions[0].entry_id = " entry_aoi ".to_string();
    doc.revisions[0].entry_id = " entry_aoi ".to_string();

    // 3.1 空白のみ選択は拒否
    assert!(preview_bible_external_send(
        &doc,
        &ExternalSendPreviewRequest {
            selected_entry_ids: vec!["   ".to_string(), "\u{3000}".to_string()],
            include_internal_notes: false,
            episode_id: None,
            scene_id: None,
            cut_id: None,
        },
    )
    .is_err());

    // 3.2 & 3.3 空白・重複・未存在混在時の重複排除・not_found 通知・空白 episode_id フォールバック
    let preview = preview_bible_external_send(
        &doc,
        &ExternalSendPreviewRequest {
            selected_entry_ids: vec![
                " entry_aoi ".to_string(),
                "   ".to_string(),
                "entry_aoi".to_string(),
                " ghost ".to_string(),
                "ghost".to_string(),
            ],
            include_internal_notes: false,
            episode_id: Some("   ".to_string()),
            scene_id: Some("  ".to_string()),
            cut_id: Some(" cut_01 ".to_string()),
        },
    )
    .expect("preview with mixed ids");
    assert!(preview.allow_external_send);
    assert!(!preview.external_send_performed);
    assert_eq!(preview.outgoing_entries.len(), 1);
    assert_eq!(preview.outgoing_entries[0].entry_id, "entry_aoi");
    assert_eq!(preview.outgoing_entries[0].adopted_version_number, 1);
    assert_eq!(preview.outgoing_entries[0].adoption_source_kind, "各話");
    assert_eq!(
        preview.outgoing_entries[0].adopted_version_id,
        "entry_aoi_v1"
    );
    assert_eq!(preview.outgoing_entries[0].summary, "冬服仕様");

    let not_found: Vec<_> = preview
        .excluded_items
        .iter()
        .filter(|x| x.reason == "not_found")
        .collect();
    assert_eq!(not_found.len(), 1);
    assert_eq!(not_found[0].entry_id, "ghost");
    assert!(preview
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_foreign" && x.reason == "cross_project"));
    assert!(preview
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_secret" && x.reason == "restricted_unreleased"));
    assert!(preview
        .excluded_items
        .iter()
        .any(|x| x.entry_id == "entry_internal" && x.reason == "internal_excluded"));

    // 3.4 任意フィールド省略旧形式 JSON からの serde 往復 + normalize
    let legacy_json = json!({
        "scope": { "project_id": "legacy_proj" },
        "entries": [
            {
                "entry_id": "e1",
                "kind": "character",
                "scope": "project",
                "owner_project_id": "legacy_proj",
                "title": "旧キャラ"
            }
        ]
    });
    let mut parsed: ProjectBibleDocument =
        serde_json::from_value(legacy_json).expect("deserialize legacy bible json");
    assert_eq!(parsed.schema_version, 1);
    assert_eq!(parsed.entries[0].current_version_number, 1);
    assert_eq!(parsed.next_proposal_seq, 1);
    assert_eq!(parsed.next_entry_seq, 1);
    parsed.normalize();
    parsed.validate().expect("legacy doc validates");
    let roundtrip: ProjectBibleDocument =
        serde_json::from_str(&serde_json::to_string(&parsed).unwrap()).unwrap();
    assert_eq!(roundtrip, parsed);
}

/// シナリオ 4: 事前点検のパス衛生・数値境界・案内文正確性
#[test]
fn scenario_4_preflight_path_hygiene_numeric_bounds_and_messages() {
    // 4.1 空/空白のみ media_pool パスが source_durations を汚染せず TrimExceedsSource を誤検出しない
    let empty_clip = PreflightClip::new("c_empty", "Empty", "   ", 0, 5_000);
    let empty_rep = run_preflight(
        &minimal_preflight_video(
            empty_clip,
            vec![PreflightMediaAsset {
                id: "a_empty".to_string(),
                name: "empty".to_string(),
                path: "   ".to_string(),
                duration_ms: Some(1_000),
            }],
        ),
        |_| true,
    );
    assert!(empty_rep.has_code(PreflightIssueCode::MissingAsset));
    assert!(!empty_rep.has_code(PreflightIssueCode::TrimExceedsSource));

    // 4.2 .trim() 前の生パスに制御文字・先頭/末尾 \n/\r/\t・\u{2028}/\u{2029}/\u{feff} があると asset_exists 非呼出で MissingAsset
    for bad_path in [
        "/tmp/a.mp4\n",
        "\n/tmp/a.mp4",
        "/tmp/a.mp4\r",
        "\t/tmp/a.mp4",
        "/tmp/a\0b.mp4",
        "/tmp/a\x07.mp4",
        "/tmp/a\x7f.mp4",
        "/tmp/a\u{2028}b.mp4",
        "/tmp/a\u{2029}b.mp4",
        "\u{feff}/tmp/a.mp4",
    ] {
        let calls = AtomicUsize::new(0);
        let proj = PreflightProject {
            id: "proj_bad_path".to_string(),
            name: "BadPath".to_string(),
            canvas_width: 1920,
            canvas_height: 1080,
            media_pool: vec![PreflightMediaAsset {
                id: "a_bad".to_string(),
                name: "bad".to_string(),
                path: bad_path.to_string(),
                duration_ms: Some(100),
            }],
            layers: vec![PreflightLayer {
                id: "l_bad".to_string(),
                name: "bad".to_string(),
                visible: true,
                opacity: 1.0,
                source_path: Some(bad_path.to_string()),
                font_check: None,
            }],
            tracks: vec![PreflightTrack {
                id: "v1".to_string(),
                name: "V".to_string(),
                kind: PreflightTrackKind::Video,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: vec![PreflightClip::new("c_bad", "bad", bad_path, 0, 1_000)],
                subtitle_cues: Vec::new(),
            }],
        };
        let rep = run_preflight(&proj, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            true
        });
        assert_eq!(
            calls.load(Ordering::SeqCst),
            0,
            "asset_exists must never be called for tainted raw path {bad_path:?}"
        );
        for tid in ["a_bad", "l_bad", "c_bad"] {
            assert!(
                rep.issues
                    .iter()
                    .any(|i| i.code == PreflightIssueCode::MissingAsset && i.target_id == tid),
                "expected MissingAsset for {tid} on path {bad_path:?}"
            );
        }
        assert!(
            !rep.has_code(PreflightIssueCode::TrimExceedsSource),
            "tainted pool path must not populate source_durations for {bad_path:?}"
        );
    }

    // 4.3 極小/極大の有限再生速度境界
    let mut tiny_clip = PreflightClip::new("c_tiny", "Tiny", "/tmp/ok.mp4", 0, u32::MAX);
    tiny_clip.speed = 1e-305;
    tiny_clip.source_duration_ms = Some(100);
    let tiny_rep = run_preflight(&minimal_preflight_video(tiny_clip, Vec::new()), |_| true);
    assert!(!tiny_rep.has_code(PreflightIssueCode::TrimExceedsSource));
    assert!(!tiny_rep.has_code(PreflightIssueCode::InvalidTimeRange));

    for huge_speed in [1e20, f64::MAX] {
        let mut huge_clip = PreflightClip::new("c_huge", "Huge", "/tmp/ok.mp4", 0, 1_000);
        huge_clip.speed = huge_speed;
        huge_clip.source_in_ms = 0;
        huge_clip.source_duration_ms = Some(1_000);
        let huge_rep = run_preflight(&minimal_preflight_video(huge_clip, Vec::new()), |_| true);
        let issue = huge_rep
            .issues
            .iter()
            .find(|i| i.code == PreflightIssueCode::TrimExceedsSource)
            .expect("huge speed must emit TrimExceedsSource");
        assert!(!issue.suggestion_ja.contains("0ms 以下"));
        assert!(
            !issue.suggestion_ja.contains("source_in_ms を下げ"),
            "when source_in_ms == 0, must not suggest lowering source_in_ms: {}",
            issue.suggestion_ja
        );
        assert!(issue.suggestion_ja.contains("再生速度"));
    }

    // 4.4 opacity 非有限値メッセージ明確化と閾値境界 (-0.0 / 0.0 / 0.001 / 0.0011 / 1.0)
    for bad_op in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut c = PreflightClip::new("c_op", "Op", "/tmp/ok.mp4", 0, 1_000);
        c.opacity = bad_op;
        let rep = run_preflight(&minimal_preflight_video(c, Vec::new()), |_| true);
        let issue = rep
            .issues
            .iter()
            .find(|i| i.code == PreflightIssueCode::InvisibleClip)
            .expect("non-finite opacity must warn InvisibleClip");
        assert!(
            issue.message_ja.contains("非有限"),
            "expected non-finite explanation, got: {}",
            issue.message_ja
        );
    }
    for inv_op in [-0.0, 0.0, 0.001] {
        let mut c = PreflightClip::new("c_op", "Op", "/tmp/ok.mp4", 0, 1_000);
        c.opacity = inv_op;
        let rep = run_preflight(&minimal_preflight_video(c, Vec::new()), |_| true);
        assert!(rep.has_code(PreflightIssueCode::InvisibleClip));
    }
    for vis_op in [0.0011, 1.0] {
        let mut c = PreflightClip::new("c_op", "Op", "/tmp/ok.mp4", 0, 1_000);
        c.opacity = vis_op;
        let rep = run_preflight(&minimal_preflight_video(c, Vec::new()), |_| true);
        assert!(!rep.has_code(PreflightIssueCode::InvisibleClip));
    }

    // 4.5 speed/time 異常境界と音声トラック誤通過防止
    for bad_speed in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -0.0, -1.0] {
        let mut ac = PreflightClip::new("a1", "A", "/tmp/a.wav", 0, 1_000);
        ac.speed = bad_speed;
        let proj = PreflightProject {
            id: "pa".to_string(),
            name: "PA".to_string(),
            canvas_width: 1920,
            canvas_height: 1080,
            media_pool: Vec::new(),
            layers: Vec::new(),
            tracks: vec![PreflightTrack {
                id: "aud".to_string(),
                name: "Aud".to_string(),
                kind: PreflightTrackKind::AudioBgm,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                clips: vec![ac],
                subtitle_cues: Vec::new(),
            }],
        };
        let rep = run_preflight(&proj, |_| true);
        assert!(rep.has_code(PreflightIssueCode::InvalidTimeRange));
        assert!(rep.has_code(PreflightIssueCode::NoAudibleAudio));
    }
    for (start, dur) in [(u32::MAX, 1), (0, 0)] {
        let c = PreflightClip::new("c_t", "T", "/tmp/a.wav", start, dur);
        let rep = run_preflight(&minimal_preflight_video(c, Vec::new()), |_| true);
        assert!(rep.has_code(PreflightIssueCode::InvalidTimeRange));
    }

    // 4.6 volume_db 境界 (-59.5 / -59.49 / NaN / ±Inf / f64::MAX + f64::MAX)
    for (tv, cv, expect_silent) in [
        (0.0, -59.5, true),
        (0.0, -59.49, false),
        (f64::NAN, 0.0, true),
        (f64::INFINITY, 0.0, true),
        (f64::NEG_INFINITY, 0.0, true),
        (f64::MAX, f64::MAX, true),
    ] {
        let mut ac = PreflightClip::new("a1", "A", "/tmp/a.wav", 0, 1_000);
        ac.volume_db = cv;
        let proj = PreflightProject {
            id: "pv".to_string(),
            name: "PV".to_string(),
            canvas_width: 1920,
            canvas_height: 1080,
            media_pool: Vec::new(),
            layers: Vec::new(),
            tracks: vec![PreflightTrack {
                id: "aud".to_string(),
                name: "Aud".to_string(),
                kind: PreflightTrackKind::AudioBgm,
                muted: false,
                solo: false,
                visible: true,
                volume_db: tv,
                clips: vec![ac],
                subtitle_cues: Vec::new(),
            }],
        };
        let rep = run_preflight(&proj, |_| true);
        assert_eq!(
            rep.has_code(PreflightIssueCode::NoAudibleAudio),
            expect_silent,
            "tv={tv}, cv={cv}"
        );
        if let Some(issue) = rep
            .issues
            .iter()
            .find(|i| i.code == PreflightIssueCode::NoAudibleAudio)
        {
            assert!(
                issue.suggestion_ja.contains("-59.5 dB"),
                "suggestion must match MIN_AUDIBLE_GAIN_DB (-59.5 dB): {}",
                issue.suggestion_ja
            );
        }
    }

    // 4.7 missing_glyphs の制御文字・行区切り・BOM の安全符号表記（レイヤー・字幕両経路）
    let fc = PreflightFontCheck {
        requested_family: "Test".to_string(),
        resolved_family: "Sans".to_string(),
        fell_back: false,
        missing_glyphs: vec![
            'A', 'A', '\0', '\n', '\r', '\t', '\x07', '\x1b', '\x7f', '\u{2028}', '\u{2029}',
            '\u{feff}', '🎬',
        ],
    };
    let glyph_proj = PreflightProject {
        id: "pg".to_string(),
        name: "PG".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool: Vec::new(),
        layers: vec![PreflightLayer {
            id: "l_g".to_string(),
            name: "Text".to_string(),
            visible: true,
            opacity: 1.0,
            source_path: None,
            font_check: Some(fc.clone()),
        }],
        tracks: vec![PreflightTrack {
            id: "sub".to_string(),
            name: "Sub".to_string(),
            kind: PreflightTrackKind::Subtitle,
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            clips: Vec::new(),
            subtitle_cues: vec![PreflightSubtitleCue {
                id: "cue_g".to_string(),
                start_ms: 0,
                end_ms: 1_000,
                text: "t".to_string(),
                font_check: Some(fc),
            }],
        }],
    };
    let g_rep = run_preflight(&glyph_proj, |_| true);
    for target in ["l_g", "cue_g"] {
        let issue = g_rep
            .issues
            .iter()
            .find(|i| i.code == PreflightIssueCode::MissingGlyphs && i.target_id == target)
            .expect("missing glyphs issue");
        assert!(
            !issue
                .message_ja
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}')),
            "{target} message_ja must not embed raw control/separator/BOM chars: {:?}",
            issue.message_ja
        );
        assert_eq!(issue.message_ja.matches("A (U+0041)").count(), 1);
        assert!(issue.message_ja.contains("U+0000"));
        assert!(issue.message_ja.contains("U+000A"));
        assert!(issue.message_ja.contains("U+000D"));
        assert!(issue.message_ja.contains("U+0009"));
        assert!(issue.message_ja.contains("U+001B"));
        assert!(issue.message_ja.contains("U+2028"));
        assert!(issue.message_ja.contains("U+2029"));
        assert!(issue.message_ja.contains("U+FEFF"));
        assert!(issue.message_ja.contains("🎬 (U+1F3AC)"));
    }
}

/// シナリオ 5: 事前点検の決定性・空コレクション・後方互換 serde 往復
#[test]
fn scenario_5_preflight_determinism_empty_collections_and_serde_compat() {
    // 5.1 空プロジェクト vs 写真のみプロジェクト
    let empty_proj = PreflightProject {
        id: "empty".to_string(),
        name: "Empty".to_string(),
        canvas_width: 0,
        canvas_height: 0,
        media_pool: Vec::new(),
        layers: Vec::new(),
        tracks: Vec::new(),
    };
    let empty_rep = run_preflight(&empty_proj, |_| true);
    assert!(empty_rep.has_code(PreflightIssueCode::NoAudibleAudio));
    assert!(empty_rep.ok);

    let photo_only = PreflightProject {
        id: "photo".to_string(),
        name: "Photo".to_string(),
        canvas_width: 0,
        canvas_height: 0,
        media_pool: Vec::new(),
        layers: vec![PreflightLayer {
            id: "l1".to_string(),
            name: "Img".to_string(),
            visible: true,
            opacity: 1.0,
            source_path: Some("/tmp/img.png".to_string()),
            font_check: None,
        }],
        tracks: Vec::new(),
    };
    assert!(run_preflight(&photo_only, |_| true).is_clean());

    // 5.2 & 5.3 字幕の決定性・接触境界・入れ子3件重なり
    let cues = vec![
        PreflightSubtitleCue {
            id: "c_outer".to_string(),
            start_ms: 0,
            end_ms: 10_000,
            text: "outer".to_string(),
            font_check: None,
        },
        PreflightSubtitleCue {
            id: "c_in1".to_string(),
            start_ms: 1_000,
            end_ms: 2_000,
            text: "in1".to_string(),
            font_check: None,
        },
        PreflightSubtitleCue {
            id: "c_in2".to_string(),
            start_ms: 3_000,
            end_ms: 4_000,
            text: "in2".to_string(),
            font_check: None,
        },
        PreflightSubtitleCue {
            id: "c_touch".to_string(),
            start_ms: 10_000,
            end_ms: 12_000,
            text: "touch".to_string(),
            font_check: None,
        },
    ];
    let mut cues_rev = cues.clone();
    cues_rev.reverse();
    let mk = |cs| PreflightProject {
        id: "sub_det".to_string(),
        name: "SubDet".to_string(),
        canvas_width: 1920,
        canvas_height: 1080,
        media_pool: Vec::new(),
        layers: Vec::new(),
        tracks: vec![PreflightTrack {
            id: "sub".to_string(),
            name: "Sub".to_string(),
            kind: PreflightTrackKind::Subtitle,
            muted: false,
            solo: false,
            visible: true,
            volume_db: 0.0,
            clips: Vec::new(),
            subtitle_cues: cs,
        }],
    };
    let r_fwd = run_preflight(&mk(cues), |_| true);
    let r_rev = run_preflight(&mk(cues_rev), |_| true);
    assert_eq!(r_fwd.issues, r_rev.issues);
    let overlaps: Vec<&str> = r_fwd
        .issues
        .iter()
        .filter(|i| i.code == PreflightIssueCode::OverlappingSubtitles)
        .map(|i| i.target_id.as_str())
        .collect();
    assert_eq!(overlaps, vec!["c_in1", "c_in2"]);

    // 5.4 旧形式 JSON（任意フィールド省略）の serde 往復 & PreflightReport::from_issues 安定整列
    let legacy_proj_json = json!({
        "id": "p_old",
        "name": "Old",
        "canvas_width": 1280,
        "canvas_height": 720,
        "media_pool": [{ "id": "m1", "name": "a.mp4", "path": "/a.mp4" }],
        "layers": [{ "id": "l1", "name": "L" }],
        "tracks": [{
            "id": "v1",
            "name": "V",
            "kind": "video",
            "clips": [{
                "id": "c1",
                "name": "C",
                "source_path": "/a.mp4",
                "start_ms": 0,
                "duration_ms": 1000
            }],
            "subtitle_cues": [{
                "id": "s1",
                "start_ms": 0,
                "end_ms": 500,
                "text": "hi"
            }]
        }]
    });
    let proj_parsed: PreflightProject =
        serde_json::from_value(legacy_proj_json).expect("legacy PreflightProject");
    assert!(proj_parsed.layers[0].visible);
    assert_eq!(proj_parsed.layers[0].opacity, 1.0);
    assert_eq!(proj_parsed.tracks[0].clips[0].speed, 1.0);
    let proj_rt: PreflightProject =
        serde_json::from_str(&serde_json::to_string(&proj_parsed).unwrap()).unwrap();
    assert_eq!(proj_rt, proj_parsed);

    let legacy_issue_json = json!({
        "severity": "warning",
        "code": "font_fallback",
        "target_id": "t1",
        "message_ja": "m",
        "suggestion_ja": "s"
    });
    let issue_parsed: PreflightIssue =
        serde_json::from_value(legacy_issue_json).expect("legacy PreflightIssue");
    assert!(issue_parsed.font_resolution.is_none());

    let sorted = PreflightReport::from_issues(vec![
        PreflightIssue {
            severity: PreflightSeverity::Warning,
            code: PreflightIssueCode::InvisibleClip,
            target_id: "w1".to_string(),
            message_ja: "w1".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
        PreflightIssue {
            severity: PreflightSeverity::Error,
            code: PreflightIssueCode::MissingAsset,
            target_id: "e1".to_string(),
            message_ja: "e1".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
        PreflightIssue {
            severity: PreflightSeverity::Warning,
            code: PreflightIssueCode::NoAudibleAudio,
            target_id: "w2".to_string(),
            message_ja: "w2".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
        PreflightIssue {
            severity: PreflightSeverity::Error,
            code: PreflightIssueCode::InvalidTimeRange,
            target_id: "e2".to_string(),
            message_ja: "e2".to_string(),
            suggestion_ja: "s".to_string(),
            font_resolution: None,
        },
    ]);
    let ordered_ids: Vec<&str> = sorted.issues.iter().map(|i| i.target_id.as_str()).collect();
    assert_eq!(ordered_ids, vec!["e1", "e2", "w1", "w2"]);

    // 5.5 pan_x = -0.0 / zoom = f64::MAX / NaN / ±Inf / 0.0 / -0.0 の非パニック境界確認
    for (pan_x, zoom, expect_invisible) in [
        (-0.0, 1.0, false),
        (0.0, f64::MAX, false),
        (0.0, f64::NAN, true),
        (0.0, f64::INFINITY, true),
        (0.0, f64::NEG_INFINITY, true),
        (0.0, 0.0, true),
        (0.0, -0.0, true),
    ] {
        let mut c = PreflightClip::new("c_z", "Z", "/tmp/ok.mp4", 0, 1_000);
        c.pan_x = pan_x;
        c.zoom = zoom;
        let rep = run_preflight(&minimal_preflight_video(c, Vec::new()), |_| true);
        assert_eq!(
            rep.has_code(PreflightIssueCode::InvisibleClip),
            expect_invisible,
            "pan_x={pan_x}, zoom={zoom}"
        );
    }
}
