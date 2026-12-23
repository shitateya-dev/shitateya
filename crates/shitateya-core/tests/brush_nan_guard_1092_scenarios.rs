//! 利用者シナリオ: ブラシ描画・マスク編集の非有限画素保護（Issue #1092）。
//!
//! 非 GUI のブラシ描画・マスク編集ドメイン層に対し、赤・緑・青・透明度のいずれかに
//! 非有限値（`NaN` / `±Infinity`）を含む `LinearCanvas` へ不透明／半透明ブラシ塗り・
//! マスク隠す（`MaskHide`）・マスク表示する（`MaskReveal`）を適用しても、
//! 塗った色が正しく定着し、全画素が有限になり、通常の有限／HDR 画素では
//! 修正前と完全に一致することを検証する。

use shitateya_core::features::render::domain::{
    apply_brush_stroke, apply_brush_strokes, BrushPoint, BrushStrokeSpec, BrushTarget,
    LinearCanvas, LinearRgba,
};

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
}

fn make_stroke(target: BrushTarget, opacity: f32, color_hex: &str) -> BrushStrokeSpec {
    BrushStrokeSpec {
        target,
        points: vec![BrushPoint::new(2.5, 2.5)],
        radius_px: 4.0,
        hardness: 1.0,
        opacity,
        color_hex: color_hex.to_string(),
        spacing: 0.25,
        selection: None,
    }
}

#[test]
fn brush_guards_non_finite_canvas_pixels_and_preserves_hdr_baseline() {
    let mut bad_cases: Vec<(&str, usize, usize)> = Vec::new();
    let bad_vals = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY];

    // 1. Opaque Paint over non-finite RGB / Alpha (covers Inf * 0.0 = NaN)
    let mut paint_opaque_checked = 0usize;
    let mut paint_opaque_failed = 0usize;
    for v in bad_vals {
        let corrupted_pixels = [
            LinearRgba::new(v, 0.2, 0.3, 1.0),
            LinearRgba::new(0.2, v, 0.3, 1.0),
            LinearRgba::new(0.2, 0.3, v, 1.0),
            LinearRgba::new(0.2, 0.3, 0.4, v),
            LinearRgba::new(v, v, v, v),
        ];
        for bad_px in corrupted_pixels {
            paint_opaque_checked += 1;
            let mut canvas = LinearCanvas::solid(5, 5, bad_px).expect("canvas");
            let stroke = make_stroke(BrushTarget::Paint, 1.0, "#ff8000");
            apply_brush_stroke(&mut canvas, &stroke).expect("opaque paint succeeds");
            let center = canvas.sample_srgb_pixel(2, 2).expect("center pixel");
            if !canvas.all_pixels_finite() || center[3] != 255 || center[0] < 245 {
                paint_opaque_failed += 1;
            }
        }
    }
    bad_cases.push(("paint_opaque", paint_opaque_checked, paint_opaque_failed));

    // 2. Semi-transparent Paint over non-finite RGB / Alpha
    let mut paint_semi_checked = 0usize;
    let mut paint_semi_failed = 0usize;
    for v in bad_vals {
        let corrupted_pixels = [
            LinearRgba::new(v, 0.2, 0.3, 0.8),
            LinearRgba::new(0.2, 0.3, 0.4, v),
            LinearRgba::new(v, v, v, v),
        ];
        for bad_px in corrupted_pixels {
            paint_semi_checked += 1;
            let mut canvas = LinearCanvas::solid(5, 5, bad_px).expect("canvas");
            let stroke = make_stroke(BrushTarget::Paint, 0.5, "#3399ff");
            apply_brush_stroke(&mut canvas, &stroke).expect("semi paint succeeds");
            let center = canvas.sample_srgb_pixel(2, 2).expect("center pixel");
            if !canvas.all_pixels_finite() || center[3] < 126 {
                paint_semi_failed += 1;
            }
        }
    }
    bad_cases.push(("paint_semi", paint_semi_checked, paint_semi_failed));

    // 3. Non-destructive MaskHide -> MaskReveal over non-finite alpha (exercises ensure_mask_buffers)
    let mut mask_checked = 0usize;
    let mut mask_failed = 0usize;
    for v in bad_vals {
        mask_checked += 1;
        let bad_px = LinearRgba::new(0.5, 0.5, 0.5, v);
        let mut canvas = LinearCanvas::solid(5, 5, bad_px).expect("canvas");
        let hide = make_stroke(BrushTarget::MaskHide, 0.6, "#000000");
        let reveal = make_stroke(BrushTarget::MaskReveal, 0.8, "#000000");
        apply_brush_strokes(&mut canvas, &[hide, reveal]).expect("mask hide/reveal succeeds");
        if !canvas.all_pixels_finite() {
            mask_failed += 1;
        }
    }
    bad_cases.push(("mask_hide_reveal", mask_checked, mask_failed));

    // 4. MaskHide followed by Paint (exercises unmasked/cov update during Paint)
    let mut mask_paint_checked = 0usize;
    let mut mask_paint_failed = 0usize;
    for v in bad_vals {
        mask_paint_checked += 1;
        let bad_px = LinearRgba::new(v, 0.2, 0.4, v);
        let mut canvas = LinearCanvas::solid(5, 5, bad_px).expect("canvas");
        let hide = make_stroke(BrushTarget::MaskHide, 0.5, "#000000");
        let paint = make_stroke(BrushTarget::Paint, 0.7, "#44dd88");
        apply_brush_strokes(&mut canvas, &[hide, paint]).expect("mask hide + paint succeeds");
        if !canvas.all_pixels_finite() {
            mask_paint_failed += 1;
        }
    }
    bad_cases.push(("mask_then_paint", mask_paint_checked, mask_paint_failed));

    for (label, checked, failed) in &bad_cases {
        eprintln!("ISSUE_1092_METRICS {label}: {failed}/{checked}");
    }

    // 5. Normal finite & HDR (r = 2.5) baseline hash check
    let mut base_canvas =
        LinearCanvas::solid(5, 5, LinearRgba::new(2.5, 0.25, 0.35, 0.85)).expect("baseline");
    apply_brush_strokes(
        &mut base_canvas,
        &[
            make_stroke(BrushTarget::MaskHide, 0.4, "#000000"),
            make_stroke(BrushTarget::Paint, 0.5, "#ffaa33"),
            make_stroke(BrushTarget::MaskReveal, 0.6, "#000000"),
        ],
    )
    .expect("baseline brush strokes succeed");

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    fnv1a_update(&mut hash, &base_canvas.to_rgba8());
    let base_hist = base_canvas.histogram();
    for v in base_hist
        .r
        .iter()
        .chain(base_hist.g.iter())
        .chain(base_hist.b.iter())
    {
        fnv1a_update(&mut hash, &v.to_le_bytes());
    }
    eprintln!("ISSUE_1092_BASELINE_HASH=0x{hash:016x}");
    assert_eq!(
        hash, 0x1316_9452_759b_bf0f,
        "normal finite/HDR baseline changed unexpectedly"
    );

    let total_failed: usize = bad_cases.iter().map(|(_, _, f)| *f).sum();
    assert_eq!(
        total_failed, 0,
        "non-finite brush/mask guard failures detected: {bad_cases:?}"
    );
}
