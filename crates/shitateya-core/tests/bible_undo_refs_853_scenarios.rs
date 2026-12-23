use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::bible_sync::{
    BibleAdoptionScopeKind, BibleAdoptionSnapshot, BibleCastingMode, BibleCastingOverride,
    BibleCastingScopeLevel, BibleCastingSlot, BibleEntryKind, BibleEntryScope,
    BibleProposalDecision, BibleProposalOperation, BibleProposalPayload, BibleProposalStatus,
    DecideBibleProposalRequest, ProposeBibleChangeRequest,
};
use shitateya_core::features::project::domain::CanvasSpec;

fn create_and_apply_entry(
    app: &ShitateyaApp,
    pid: &str,
    key: &str,
    title: &str,
) -> (String, String) {
    let (_, proposed) = app
        .propose_bible_change(
            pid,
            ProposeBibleChangeRequest {
                operation: BibleProposalOperation::CreateEntry,
                target_entry_id: None,
                target_scope_kind: None,
                target_scope_id: None,
                base_revision_hash: None,
                idempotency_key: Some(key.to_string()),
                payload: BibleProposalPayload {
                    kind: Some(BibleEntryKind::Prop),
                    scope: Some(BibleEntryScope::Project),
                    title: Some(title.to_string()),
                    summary: Some("初版".to_string()),
                    ..Default::default()
                },
                reason: "テスト登録".to_string(),
                source_label: "CLI".to_string(),
                now_iso: "2026-12-23T00:00:00Z".to_string(),
            },
        )
        .expect("propose create");
    let (_, applied) = app
        .decide_bible_proposal(
            pid,
            DecideBibleProposalRequest {
                proposal_id: proposed.proposal.proposal_id.clone(),
                decision: BibleProposalDecision::Apply,
                note: String::new(),
                allow_unpin: false,
                now_iso: "2026-12-23T00:00:01Z".to_string(),
            },
        )
        .expect("apply create");
    let entry_id = applied
        .undo_snapshot
        .as_ref()
        .and_then(|u| u.created_entry_id.clone())
        .expect("created_entry_id");
    (proposed.proposal.proposal_id, entry_id)
}

#[test]
fn scenario_create_entry_undo_blocks_dangling_adoptions_and_overrides() {
    let app = ShitateyaApp::new();
    let created = app
        .create_project(
            "Bible Undo Refs 853".to_string(),
            CanvasSpec {
                width: 640,
                height: 360,
                fps: 24,
                background_hex: "#141518".to_string(),
            },
            "gui",
        )
        .expect("create project");
    let pid = created.document.id;

    // 1. Unpinned adoption referencing created entry
    let (prop_unpinned, eid_unpinned) =
        create_and_apply_entry(&app, &pid, "idem_unpinned", "懐中時計");
    let mut doc = app.get_project(&pid).unwrap().document.bible.unwrap();
    doc.adoptions.push(BibleAdoptionSnapshot {
        entry_id: eid_unpinned.clone(),
        scope_kind: BibleAdoptionScopeKind::Episode,
        scope_id: "ep_1".to_string(),
        adopted_version_number: 1,
        adopted_version_id: format!("{eid_unpinned}_v1"),
        pinned: false,
        approved: false,
        reason: "第1話で採用（未固定）".to_string(),
    });
    app.set_bible_document(&pid, Some(doc)).unwrap();

    let res_unpinned = app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: prop_unpinned,
            decision: BibleProposalDecision::Undo,
            note: String::new(),
            allow_unpin: false,
            now_iso: "2026-12-23T00:01:00Z".to_string(),
        },
    );
    let doc_after_unpinned = app.get_project(&pid).unwrap().document.bible.unwrap();
    let unpinned_entry_kept = doc_after_unpinned
        .entries
        .iter()
        .any(|e| e.entry_id == eid_unpinned);
    let unpinned_rev_kept = doc_after_unpinned
        .revisions
        .iter()
        .any(|r| r.entry_id == eid_unpinned);
    let unpinned_adopt_kept = doc_after_unpinned
        .adoptions
        .iter()
        .any(|a| a.entry_id == eid_unpinned);
    println!(
        "CASE unpinned_adoption: rejected={} entry_kept={unpinned_entry_kept} rev_kept={unpinned_rev_kept} adoption_kept={unpinned_adopt_kept} err={:?}",
        res_unpinned.is_err(),
        res_unpinned.as_ref().err().map(ToString::to_string)
    );

    // 2. Casting override referencing created entry
    let (prop_override, eid_override) =
        create_and_apply_entry(&app, &pid, "idem_override", "古い鍵");
    let mut doc = app.get_project(&pid).unwrap().document.bible.unwrap();
    doc.casting_overrides.push(BibleCastingOverride {
        scope_kind: BibleCastingScopeLevel::Cut,
        scope_id: "cut_01".to_string(),
        slot: BibleCastingSlot::Prop,
        mode: BibleCastingMode::Set,
        value: "錆びた鍵".to_string(),
        reason: "カット1で小道具指定".to_string(),
        entry_id: Some(eid_override.clone()),
    });
    app.set_bible_document(&pid, Some(doc)).unwrap();

    let res_override = app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: prop_override,
            decision: BibleProposalDecision::Undo,
            note: String::new(),
            allow_unpin: false,
            now_iso: "2026-12-23T00:02:00Z".to_string(),
        },
    );
    let doc_after_override = app.get_project(&pid).unwrap().document.bible.unwrap();
    let override_entry_kept = doc_after_override
        .entries
        .iter()
        .any(|e| e.entry_id == eid_override);
    let override_rev_kept = doc_after_override
        .revisions
        .iter()
        .any(|r| r.entry_id == eid_override);
    let override_kept = doc_after_override
        .casting_overrides
        .iter()
        .any(|o| o.entry_id.as_deref() == Some(eid_override.as_str()));
    println!(
        "CASE casting_override: rejected={} entry_kept={override_entry_kept} rev_kept={override_rev_kept} override_kept={override_kept} err={:?}",
        res_override.is_err(),
        res_override.as_ref().err().map(ToString::to_string)
    );

    // 3. Pinned adoption referencing created entry with allow_unpin = true
    let (prop_pinned, eid_pinned) =
        create_and_apply_entry(&app, &pid, "idem_pinned_allow_unpin", "赤い外套");
    let mut doc = app.get_project(&pid).unwrap().document.bible.unwrap();
    doc.adoptions.push(BibleAdoptionSnapshot {
        entry_id: eid_pinned.clone(),
        scope_kind: BibleAdoptionScopeKind::Episode,
        scope_id: "ep_2".to_string(),
        adopted_version_number: 1,
        adopted_version_id: format!("{eid_pinned}_v1"),
        pinned: true,
        approved: true,
        reason: "第2話で固定承認".to_string(),
    });
    app.set_bible_document(&pid, Some(doc)).unwrap();

    let res_pinned = app.decide_bible_proposal(
        &pid,
        DecideBibleProposalRequest {
            proposal_id: prop_pinned,
            decision: BibleProposalDecision::Undo,
            note: String::new(),
            allow_unpin: true,
            now_iso: "2026-12-23T00:03:00Z".to_string(),
        },
    );
    let doc_after_pinned = app.get_project(&pid).unwrap().document.bible.unwrap();
    let pinned_entry_kept = doc_after_pinned
        .entries
        .iter()
        .any(|e| e.entry_id == eid_pinned);
    let pinned_rev_kept = doc_after_pinned
        .revisions
        .iter()
        .any(|r| r.entry_id == eid_pinned);
    let pinned_adopt_kept = doc_after_pinned
        .adoptions
        .iter()
        .any(|a| a.entry_id == eid_pinned && a.pinned);
    println!(
        "CASE pinned_allow_unpin: rejected={} entry_kept={pinned_entry_kept} rev_kept={pinned_rev_kept} adoption_kept={pinned_adopt_kept} err={:?}",
        res_pinned.is_err(),
        res_pinned.as_ref().err().map(ToString::to_string)
    );

    // 4. Unreferenced entry can still be undone cleanly
    let (prop_free, eid_free) = create_and_apply_entry(&app, &pid, "idem_unreferenced", "一時メモ");
    let (_, undone_free) = app
        .decide_bible_proposal(
            &pid,
            DecideBibleProposalRequest {
                proposal_id: prop_free,
                decision: BibleProposalDecision::Undo,
                note: "不要のため取り消し".to_string(),
                allow_unpin: false,
                now_iso: "2026-12-23T00:04:00Z".to_string(),
            },
        )
        .expect("unreferenced CreateEntry undo must succeed");
    let doc_after_free = app.get_project(&pid).unwrap().document.bible.unwrap();
    let free_removed = !doc_after_free
        .entries
        .iter()
        .any(|e| e.entry_id == eid_free)
        && !doc_after_free
            .revisions
            .iter()
            .any(|r| r.entry_id == eid_free)
        && undone_free.status == BibleProposalStatus::Undone;
    println!("CASE unreferenced_undo: removed={free_removed}");

    assert!(
        res_unpinned.is_err(),
        "unpinned adoption must block CreateEntry undo"
    );
    assert!(unpinned_entry_kept && unpinned_rev_kept && unpinned_adopt_kept);
    assert!(
        res_override.is_err(),
        "casting override must block CreateEntry undo"
    );
    assert!(override_entry_kept && override_rev_kept && override_kept);
    assert!(
        res_pinned.is_err(),
        "pinned adoption must block CreateEntry undo even when allow_unpin=true"
    );
    assert!(pinned_entry_kept && pinned_rev_kept && pinned_adopt_kept);
    assert!(free_removed);
}
