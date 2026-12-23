//! 利用者シナリオ: 親子階層変形の焼き込み処理における異常時刻保護（Issue #1141）。
//!
//! 親子連動解除・親付け替え・支点変更の各処理へ `NaN` / `±Infinity` の時刻値が渡されても、
//! 親要素評価と同じ基準時刻 `0.0` で安全に退避し、通常の有限時刻では変更前とビット単位で
//! 完全一致することを検証する。

use shitateya_core::features::timeline::domain::{
    bake_reparent_transform_at_ms, bake_unparent_transform_at_ms,
    compensate_anchor_change_preserving_visual, BakedHierarchyTransform, ClipTransform, EasingKind,
    KeyframeProperty, KeyframeSpec, ResolvedClipHierarchy, ResolvedHierarchyAncestor,
};

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

fn hash_baked(hash: &mut u64, baked: &BakedHierarchyTransform) {
    let t = &baked.transform;
    for v in [
        t.pan_x,
        t.pan_y,
        t.zoom,
        t.rotation_deg,
        t.opacity,
        t.crop_x,
        t.crop_y,
        t.crop_width,
        t.crop_height,
    ] {
        fnv1a_update(hash, &v.to_bits().to_le_bytes());
    }
    for kf in &baked.keyframes {
        fnv1a_update(hash, &kf.time_ms.to_le_bytes());
        fnv1a_update(hash, &kf.value.to_bits().to_le_bytes());
    }
}

fn baked_is_finite(baked: &BakedHierarchyTransform) -> bool {
    let t = &baked.transform;
    t.pan_x.is_finite()
        && t.pan_y.is_finite()
        && t.zoom.is_finite()
        && t.rotation_deg.is_finite()
        && t.opacity.is_finite()
        && baked.keyframes.iter().all(|k| k.value.is_finite())
}

fn kf(time_ms: u32, property: KeyframeProperty, value: f64) -> KeyframeSpec {
    KeyframeSpec {
        id: format!("kf_{time_ms}_{property:?}"),
        time_ms,
        property,
        value,
        easing: EasingKind::Linear,
    }
}

fn sample_child_and_parents() -> (
    ClipTransform,
    Vec<KeyframeSpec>,
    ResolvedClipHierarchy,
    Vec<ResolvedHierarchyAncestor>,
) {
    let base = ClipTransform {
        pan_x: 0.1,
        pan_y: -0.05,
        zoom: 1.0,
        rotation_deg: 0.0,
        ..ClipTransform::default()
    };
    let child_kfs = vec![
        kf(0, KeyframeProperty::PanX, 0.05),
        kf(2_000, KeyframeProperty::PanX, 0.35),
        kf(0, KeyframeProperty::Zoom, 1.0),
        kf(2_000, KeyframeProperty::Zoom, 1.6),
        kf(0, KeyframeProperty::Rotation, 0.0),
        kf(2_000, KeyframeProperty::Rotation, 45.0),
    ];
    let current_hierarchy = ResolvedClipHierarchy {
        anchor_x: 0.2,
        anchor_y: -0.1,
        ancestors: vec![ResolvedHierarchyAncestor {
            clip_id: "parent_old".to_string(),
            start_ms: 0,
            duration_ms: 2_000,
            transform: ClipTransform::default(),
            keyframes: vec![
                kf(0, KeyframeProperty::PanX, 0.0),
                kf(2_000, KeyframeProperty::PanX, 0.2),
                kf(0, KeyframeProperty::Rotation, 10.0),
                kf(2_000, KeyframeProperty::Rotation, 30.0),
            ],
            anchor_x: 0.0,
            anchor_y: 0.0,
        }],
    };
    let new_parents = vec![ResolvedHierarchyAncestor {
        clip_id: "parent_new".to_string(),
        start_ms: 0,
        duration_ms: 2_000,
        transform: ClipTransform {
            pan_x: -0.15,
            pan_y: 0.1,
            zoom: 1.2,
            rotation_deg: -15.0,
            ..ClipTransform::default()
        },
        keyframes: Vec::new(),
        anchor_x: 0.1,
        anchor_y: 0.1,
    }];
    (base, child_kfs, current_hierarchy, new_parents)
}

#[test]
fn scenario_1_non_finite_time_matches_zero_baseline_across_all_bake_ops() {
    let (base, child_kfs, current_hierarchy, new_parents) = sample_child_and_parents();

    let unparent_zero = bake_unparent_transform_at_ms(
        0,
        2_000,
        &base,
        &child_kfs,
        &current_hierarchy,
        0.0,
        1920,
        1080,
        30,
    )
    .expect("unparent baseline");
    let reparent_zero = bake_reparent_transform_at_ms(
        0,
        2_000,
        &base,
        &child_kfs,
        &current_hierarchy,
        &new_parents,
        0.0,
        1920,
        1080,
        30,
    )
    .expect("reparent baseline");
    let anchor_zero = compensate_anchor_change_preserving_visual(
        0, 2_000, &base, &child_kfs, 0.2, -0.1, -0.3, 0.25, 0.0, 1920, 1080, 30,
    )
    .expect("anchor baseline");

    let mut checked = 0usize;
    let mut failed = 0usize;
    for (label, t_ms) in [
        ("nan", f64::NAN),
        ("pos_inf", f64::INFINITY),
        ("neg_inf", f64::NEG_INFINITY),
    ] {
        checked += 3;
        let u = bake_unparent_transform_at_ms(
            0,
            2_000,
            &base,
            &child_kfs,
            &current_hierarchy,
            t_ms,
            1920,
            1080,
            30,
        )
        .expect("unparent non-finite");
        if !baked_is_finite(&u) || u != unparent_zero {
            failed += 1;
            eprintln!(
                "UNPARENT_MISMATCH t={label} finite={} eq_zero={}",
                baked_is_finite(&u),
                u == unparent_zero
            );
        }

        let r = bake_reparent_transform_at_ms(
            0,
            2_000,
            &base,
            &child_kfs,
            &current_hierarchy,
            &new_parents,
            t_ms,
            1920,
            1080,
            30,
        )
        .expect("reparent non-finite");
        if !baked_is_finite(&r) || r != reparent_zero {
            failed += 1;
            eprintln!(
                "REPARENT_MISMATCH t={label} finite={} eq_zero={}",
                baked_is_finite(&r),
                r == reparent_zero
            );
        }

        let a = compensate_anchor_change_preserving_visual(
            0, 2_000, &base, &child_kfs, 0.2, -0.1, -0.3, 0.25, t_ms, 1920, 1080, 30,
        )
        .expect("anchor non-finite");
        if !baked_is_finite(&a) || a != anchor_zero {
            failed += 1;
            eprintln!(
                "ANCHOR_MISMATCH t={label} finite={} eq_zero={}",
                baked_is_finite(&a),
                a == anchor_zero
            );
        }
    }

    eprintln!("ISSUE_1141_METRICS bake_time_guard: {failed}/{checked}");
    assert_eq!(
        failed, 0,
        "transform bake non-finite time mismatches detected"
    );
}

#[test]
fn scenario_2_normal_finite_time_baseline_is_bit_identical() {
    let (base, child_kfs, current_hierarchy, new_parents) = sample_child_and_parents();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;

    let u = bake_unparent_transform_at_ms(
        0,
        2_000,
        &base,
        &child_kfs,
        &current_hierarchy,
        1_250.0,
        1920,
        1080,
        30,
    )
    .expect("unparent normal");
    let r = bake_reparent_transform_at_ms(
        0,
        2_000,
        &base,
        &child_kfs,
        &current_hierarchy,
        &new_parents,
        1_250.0,
        1920,
        1080,
        30,
    )
    .expect("reparent normal");
    let a = compensate_anchor_change_preserving_visual(
        0, 2_000, &base, &child_kfs, 0.2, -0.1, -0.3, 0.25, 1_250.0, 1920, 1080, 30,
    )
    .expect("anchor normal");

    hash_baked(&mut hash, &u);
    hash_baked(&mut hash, &r);
    hash_baked(&mut hash, &a);
    eprintln!("ISSUE_1141_BASELINE_HASH=0x{hash:016x}");
    // 変更前（origin/main）の同一入力に対する焼き込み結果ハッシュと完全一致を確認
    assert_eq!(
        hash, 0xdb45_7f7b_dbbb_d8e5,
        "通常の有限時刻における親子階層変形焼き込み結果が変更前と一致していません"
    );
}
