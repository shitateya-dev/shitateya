//! 利用者シナリオ: 別シリーズの共有識別子が混入した作品の自動参加防止
//! （フェイルクローズ、Issue #1006）。

use shitateya_core::features::project::domain::production::{
    build_series_membership_context, can_share_settings_between, create_series_record,
    is_standalone_production, reconcile_production_context, ProductionDeliverableKind,
    ProjectProductionContext,
};

fn setup_series() -> (
    shitateya_core::features::project::domain::production::SeriesRecord,
    shitateya_core::features::project::domain::production::SeriesRecord,
) {
    let series_a = create_series_record(
        "series_a".to_string(),
        "シリーズA・新装版",
        "scope_a".to_string(),
        "2026-12-23T00:00:00Z".to_string(),
    )
    .expect("create series A");
    let series_b = create_series_record(
        "series_b".to_string(),
        "シリーズB・別案件",
        "scope_b".to_string(),
        "2026-12-23T00:00:00Z".to_string(),
    )
    .expect("create series B");
    (series_a, series_b)
}

#[test]
fn scenario_1_foreign_shared_scope_id_is_cleared_to_none_on_reconcile() {
    let (series_a, series_b) = setup_series();
    let registry = vec![series_a.clone(), series_b.clone()];

    // シリーズAに正規参加している作品A1
    let mut work_a1 = build_series_membership_context(
        None,
        "uid_a1",
        &series_a,
        None,
        ProductionDeliverableKind::Main,
        true,
    )
    .expect("work_a1 context");

    // 所属はシリーズAだが、別シリーズBの共有識別子が混入している作品A2
    let mut work_a2_contaminated = ProjectProductionContext {
        production_uid: "uid_a2".to_string(),
        series_id: Some(series_a.id.clone()),
        series_title: Some("旧タイトル".to_string()),
        episode_id: None,
        episode_number: None,
        episode_order: None,
        episode_title: None,
        deliverable_kind: ProductionDeliverableKind::Main,
        shared_scope_id: Some(series_b.shared_scope_id.clone()),
    };

    reconcile_production_context(&mut work_a1, &registry);
    reconcile_production_context(&mut work_a2_contaminated, &registry);

    let can_share = can_share_settings_between(Some(&work_a1), Some(&work_a2_contaminated));
    println!(
        "SCENARIO1 a2_series_title={:?} a2_shared_scope={:?} can_share_with_a1={}",
        work_a2_contaminated.series_title, work_a2_contaminated.shared_scope_id, can_share
    );

    assert_eq!(
        work_a2_contaminated.series_title.as_deref(),
        Some("シリーズA・新装版"),
        "表示名は所属シリーズAの最新値へ更新されること"
    );
    assert_eq!(
        work_a2_contaminated.shared_scope_id, None,
        "異シリーズの共有識別子が混入した作品は未参加状態（None）へ解除されること"
    );
    assert!(
        !can_share,
        "不一致の共有識別子を持っていた作品が正規参加作品と共有可能になってはいけません"
    );
}

#[test]
fn scenario_2_valid_opt_in_opt_out_and_standalone_works_are_preserved() {
    let (series_a, series_b) = setup_series();
    let registry = vec![series_a.clone(), series_b];

    let mut work_a1 = build_series_membership_context(
        None,
        "uid_a1",
        &series_a,
        None,
        ProductionDeliverableKind::Main,
        true,
    )
    .expect("work_a1");
    let mut work_a3 = build_series_membership_context(
        None,
        "uid_a3",
        &series_a,
        None,
        ProductionDeliverableKind::Trailer,
        true,
    )
    .expect("work_a3");
    let mut work_a4_opt_out = build_series_membership_context(
        None,
        "uid_a4",
        &series_a,
        None,
        ProductionDeliverableKind::Bonus,
        false,
    )
    .expect("work_a4");
    let mut standalone = ProjectProductionContext {
        production_uid: "uid_s1".to_string(),
        series_id: None,
        series_title: None,
        episode_id: None,
        episode_number: None,
        episode_order: None,
        episode_title: None,
        deliverable_kind: ProductionDeliverableKind::Standalone,
        shared_scope_id: None,
    };

    reconcile_production_context(&mut work_a1, &registry);
    reconcile_production_context(&mut work_a3, &registry);
    reconcile_production_context(&mut work_a4_opt_out, &registry);
    reconcile_production_context(&mut standalone, &registry);

    let share_a1_a3 = can_share_settings_between(Some(&work_a1), Some(&work_a3));
    let share_a1_a4 = can_share_settings_between(Some(&work_a1), Some(&work_a4_opt_out));
    let standalone_flag = is_standalone_production(Some(&standalone));

    println!(
        "SCENARIO2 a1_scope={:?} a3_scope={:?} a4_scope={:?} share_a1_a3={} share_a1_a4={} standalone={}",
        work_a1.shared_scope_id,
        work_a3.shared_scope_id,
        work_a4_opt_out.shared_scope_id,
        share_a1_a3,
        share_a1_a4,
        standalone_flag
    );

    assert_eq!(work_a1.shared_scope_id.as_deref(), Some("scope_a"));
    assert_eq!(work_a3.shared_scope_id.as_deref(), Some("scope_a"));
    assert!(share_a1_a3);
    assert_eq!(work_a4_opt_out.shared_scope_id, None);
    assert!(!share_a1_a4);
    assert!(standalone_flag);
    assert_eq!(standalone.shared_scope_id, None);
}
