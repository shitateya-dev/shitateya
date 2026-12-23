//! 利用者シナリオ: 字幕アニメーション合成の非有限値保護（Issue #1130）。
//!
//! 字幕オーバーレイ合成処理へ非有限の不透明度（`NaN` / `±Inf`）や縦方向の位置ずれ
//! （`NaN` / `±Inf`）が渡されても、非有限不透明度では映り込みせず、非有限位置ずれでは
//! 基準位置（`0`）へ退避し、通常の有限値では変更前とビット完全一致することを検証する。

use image::{Rgba, RgbaImage};
use shitateya_core::features::timeline::adapters::composite_subtitle;
use shitateya_core::features::timeline::domain::SubtitleMotion;

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

fn background_canvas() -> RgbaImage {
    RgbaImage::from_pixel(24, 24, Rgba([20, 40, 80, 255]))
}

fn subtitle_overlay() -> RgbaImage {
    let mut img = RgbaImage::from_pixel(24, 24, Rgba([0, 0, 0, 0]));
    for y in 8..14 {
        for x in 4..20 {
            img.put_pixel(x, y, Rgba([250, 240, 220, 255]));
        }
    }
    img
}

#[test]
fn scenario_1_non_finite_opacity_skips_compositing() {
    let bg = background_canvas();
    let sub = subtitle_overlay();
    let cases = [
        ("nan", f64::NAN),
        ("pos_inf", f64::INFINITY),
        ("neg_inf", f64::NEG_INFINITY),
    ];

    let mut failed = 0usize;
    for (label, opacity) in cases {
        let mut canvas = bg.clone();
        composite_subtitle(
            &mut canvas,
            &sub,
            SubtitleMotion {
                opacity,
                offset_y_px: 0.0,
            },
        );
        if canvas.as_raw() != bg.as_raw() {
            failed += 1;
            eprintln!("OPACITY_LEAK case={label}");
        }
    }

    eprintln!("ISSUE_1130_METRICS opacity_guard: {failed}/{}", cases.len());
    assert_eq!(failed, 0, "non-finite subtitle opacity leaked onto canvas");
}

#[test]
fn scenario_2_non_finite_offset_y_falls_back_to_zero() {
    let bg = background_canvas();
    let sub = subtitle_overlay();

    let mut expected = bg.clone();
    composite_subtitle(
        &mut expected,
        &sub,
        SubtitleMotion {
            opacity: 1.0,
            offset_y_px: 0.0,
        },
    );

    let cases = [
        ("nan", f64::NAN),
        ("pos_inf", f64::INFINITY),
        ("neg_inf", f64::NEG_INFINITY),
    ];

    let mut failed = 0usize;
    for (label, offset_y_px) in cases {
        let mut canvas = bg.clone();
        composite_subtitle(
            &mut canvas,
            &sub,
            SubtitleMotion {
                opacity: 1.0,
                offset_y_px,
            },
        );
        if canvas.as_raw() != expected.as_raw() {
            failed += 1;
            eprintln!("OFFSET_MISMATCH case={label}");
        }
    }

    eprintln!("ISSUE_1130_METRICS offset_guard: {failed}/{}", cases.len());
    assert_eq!(
        failed, 0,
        "non-finite subtitle offset_y did not fall back to 0"
    );
}

#[test]
fn scenario_3_normal_finite_composite_baseline_is_bit_identical() {
    let bg = background_canvas();
    let sub = subtitle_overlay();
    let opacities = [0.0_f64, 0.45, 1.0];
    let offsets = [-6.0_f64, 0.0, 5.5];

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &opacity in &opacities {
        for &offset_y_px in &offsets {
            let mut canvas = bg.clone();
            composite_subtitle(
                &mut canvas,
                &sub,
                SubtitleMotion {
                    opacity,
                    offset_y_px,
                },
            );
            fnv1a_update(&mut hash, canvas.as_raw());
        }
    }

    eprintln!("ISSUE_1130_BASELINE_HASH=0x{hash:016x}");
    // 変更前（origin/main）の同一入力に対する合成画素ハッシュと完全一致を確認
    assert_eq!(
        hash, 0x33a4_d657_45d8_a7e5,
        "通常の有限値による字幕合成結果が変更前と一致していません"
    );
}
