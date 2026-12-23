//! 利用者シナリオ: 選択範囲のぼかし合成・非有限画素保護（Issue #1100）。
//!
//! 非 GUI の選択範囲合成ドメイン層に対し、元画像・加工後画像のいずれかに
//! 非有限値（`NaN` / `±Infinity`）や加算オーバーフロー（`f32::MAX` 同士）が含まれる状態で
//! 選択範囲の内部（重み 1.0 付近）およびぼかし境界（中間重み）を合成しても、
//! 全画素が有限・安全な透明度範囲に収まり、通常の有限／HDR 画素では修正前と完全一致することを検証する。

use shitateya_core::features::render::domain::{
    blend_canvas_with_selection, build_selection_mask, LinearCanvas, LinearRgba, SelectionSpec,
};

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
}

#[test]
fn selection_blend_guards_non_finite_pixels_and_preserves_hdr_baseline() {
    let mask_feathered =
        build_selection_mask(24, 24, &SelectionSpec::rectangle(6.0, 6.0, 12.0, 12.0, 4.0))
            .expect("feathered mask");
    let mask_interior =
        build_selection_mask(8, 8, &SelectionSpec::rectangle(0.0, 0.0, 8.0, 8.0, 0.0))
            .expect("full interior mask");

    let mut bad_cases: Vec<(&str, usize, usize)> = Vec::new();
    let bad_vals = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY];

    // 1. Full interior adoption (w >= 1.0 - 1e-6) with non-finite modified pixels
    let mut interior_checked = 0usize;
    let mut interior_failed = 0usize;
    for v in bad_vals {
        for bad_src in [
            LinearRgba::new(v, 0.2, 0.3, 1.0),
            LinearRgba::new(0.2, v, 0.3, 1.0),
            LinearRgba::new(0.2, 0.3, v, 1.0),
            LinearRgba::new(0.2, 0.3, 0.4, v),
            LinearRgba::new(v, v, v, v),
        ] {
            interior_checked += 1;
            let mut orig = LinearCanvas::solid(8, 8, LinearRgba::new(0.4, 0.5, 0.6, 1.0))
                .expect("orig canvas");
            let modified = LinearCanvas::solid(8, 8, bad_src).expect("modified canvas");
            blend_canvas_with_selection(&mut orig, &modified, &mask_interior)
                .expect("interior blend succeeds");
            if !orig.all_pixels_finite() {
                interior_failed += 1;
            }
        }
    }
    bad_cases.push(("interior_full_weight", interior_checked, interior_failed));

    // 2. Feathered border blend (0 < w < 1) with non-finite dst, non-finite src, and f32::MAX overflow
    let mut border_checked = 0usize;
    let mut border_failed = 0usize;
    for v in bad_vals {
        // Bad src over finite dst
        border_checked += 1;
        let mut orig =
            LinearCanvas::solid(24, 24, LinearRgba::new(0.4, 0.5, 0.6, 0.8)).expect("orig");
        let modified = LinearCanvas::solid(24, 24, LinearRgba::new(v, 0.3, v, v)).expect("mod");
        blend_canvas_with_selection(&mut orig, &modified, &mask_feathered)
            .expect("feathered blend bad src");
        if !orig.all_pixels_finite() {
            border_failed += 1;
        }

        // Finite src over bad dst (full mask covers every pixel including border)
        border_checked += 1;
        let mut half_orig =
            LinearCanvas::solid(24, 24, LinearRgba::new(v, 0.3, 0.5, v)).expect("half bad");
        let half_mod =
            LinearCanvas::solid(24, 24, LinearRgba::new(0.8, 0.7, 0.2, 1.0)).expect("half mod");
        let full_mask = build_selection_mask(
            24,
            24,
            &SelectionSpec::rectangle(-100.0, -100.0, 200.0, 200.0, 0.0),
        )
        .expect("full mask");
        blend_canvas_with_selection(&mut half_orig, &half_mod, &full_mask)
            .expect("full blend bad dst");
        let mut check_src_dst =
            LinearCanvas::solid(24, 24, LinearRgba::new(0.2, 0.3, 0.4, 0.8)).expect("check");
        let bad_mod = LinearCanvas::solid(24, 24, LinearRgba::new(v, v, v, v)).expect("bad_mod");
        blend_canvas_with_selection(&mut check_src_dst, &bad_mod, &mask_feathered)
            .expect("bad_mod feathered");
        if !half_orig.all_pixels_finite() || !check_src_dst.all_pixels_finite() {
            border_failed += 1;
        }
    }

    // Extreme finite overflow: f32::MAX + f32::MAX at w = 0.5 stays finite (f32::MAX * 0.5 + f32::MAX * 0.5 == Inf in some rounding!)
    border_checked += 1;
    let mut ov_orig =
        LinearCanvas::solid(24, 24, LinearRgba::new(f32::MAX, f32::MAX, f32::MAX, 1.0))
            .expect("ov orig");
    let ov_mod = LinearCanvas::solid(24, 24, LinearRgba::new(f32::MAX, f32::MAX, f32::MAX, 1.0))
        .expect("ov mod");
    blend_canvas_with_selection(&mut ov_orig, &ov_mod, &mask_feathered)
        .expect("overflow blend succeeds");
    if !ov_orig.all_pixels_finite() {
        border_failed += 1;
    }

    // Opposite-sign bad src + dst at feathered border (Inf + -Inf = NaN)
    border_checked += 1;
    let mut opp_orig =
        LinearCanvas::solid(24, 24, LinearRgba::new(0.2, 0.3, 0.4, 1.0)).expect("opp orig");
    let opp_mod = LinearCanvas::solid(
        24,
        24,
        LinearRgba::new(f32::NEG_INFINITY, f32::INFINITY, f32::NAN, f32::INFINITY),
    )
    .expect("opp mod");
    blend_canvas_with_selection(&mut opp_orig, &opp_mod, &mask_feathered)
        .expect("opp blend succeeds");
    if !opp_orig.all_pixels_finite() {
        border_failed += 1;
    }
    bad_cases.push(("feathered_border", border_checked, border_failed));

    for (label, checked, failed) in &bad_cases {
        eprintln!("ISSUE_1100_METRICS {label}: {failed}/{checked}");
    }

    // 3. Normal finite & HDR (r = 2.4) baseline hash check
    let mut base_orig =
        LinearCanvas::solid(24, 24, LinearRgba::new(2.4, 0.2, 0.3, 0.9)).expect("base orig");
    let base_mod =
        LinearCanvas::solid(24, 24, LinearRgba::new(0.8, 1.6, 0.4, 0.7)).expect("base mod");
    blend_canvas_with_selection(&mut base_orig, &base_mod, &mask_feathered)
        .expect("baseline blend succeeds");

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    fnv1a_update(&mut hash, &base_orig.to_rgba8());
    let base_hist = base_orig.histogram();
    for v in base_hist
        .r
        .iter()
        .chain(base_hist.g.iter())
        .chain(base_hist.b.iter())
    {
        fnv1a_update(&mut hash, &v.to_le_bytes());
    }
    eprintln!("ISSUE_1100_BASELINE_HASH=0x{hash:016x}");
    assert_eq!(
        hash, 0xc9c0_89d5_7b17_46cc,
        "normal finite/HDR baseline changed unexpectedly"
    );

    let total_failed: usize = bad_cases.iter().map(|(_, _, f)| *f).sum();
    assert_eq!(
        total_failed, 0,
        "non-finite selection blend failures detected: {bad_cases:?}"
    );
}
