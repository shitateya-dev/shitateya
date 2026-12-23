//! 利用者シナリオ: 滑らかなズームとぼかしキーフレーム評価の非有限値保護（Issue #1037）。

use shitateya_core::features::timeline::domain::{
    evaluate_blur_radius_at_ms_with_fps, evaluate_keyframes_at_ms_f64_with_fps,
    resolve_smooth_zoom_transform, ClipTransform, EasingKind, KeyframeProperty, KeyframeSpec,
};

fn kf(id: &str, time_ms: u32, property: KeyframeProperty, value: f64) -> KeyframeSpec {
    KeyframeSpec {
        id: id.to_string(),
        time_ms,
        property,
        value,
        easing: EasingKind::Linear,
    }
}

#[test]
fn scenario_1_nan_time_returns_first_keyframe_instead_of_jumping_to_end() {
    let kfs = vec![
        kf("k0", 0, KeyframeProperty::Zoom, 1.0),
        kf("k1", 1_000, KeyframeProperty::Zoom, 3.0),
    ];

    let at_nan =
        evaluate_keyframes_at_ms_f64_with_fps(&kfs, KeyframeProperty::Zoom, f64::NAN, None);
    let at_ninf = evaluate_keyframes_at_ms_f64_with_fps(
        &kfs,
        KeyframeProperty::Zoom,
        f64::NEG_INFINITY,
        None,
    );
    let at_pinf =
        evaluate_keyframes_at_ms_f64_with_fps(&kfs, KeyframeProperty::Zoom, f64::INFINITY, None);

    println!("SCENARIO1 at_nan={at_nan:?} at_ninf={at_ninf:?} at_pinf={at_pinf:?}");

    assert_eq!(
        at_nan,
        Some(1.0),
        "評価時刻が NaN のとき末尾値へ飛躍してはいけません: {at_nan:?}"
    );
    assert_eq!(at_ninf, Some(1.0));
    assert_eq!(at_pinf, Some(3.0));
}

#[test]
fn scenario_2_non_finite_keyframe_values_do_not_poison_transform_or_blur() {
    let base = ClipTransform {
        pan_x: 0.1,
        pan_y: -0.1,
        zoom: 1.25,
        rotation_deg: 15.0,
        opacity: 0.8,
        crop_x: 0.05,
        crop_y: 0.05,
        crop_width: 0.8,
        crop_height: 0.8,
    };

    let bad_kfs = vec![
        kf("z", 0, KeyframeProperty::Zoom, f64::NAN),
        kf("o", 0, KeyframeProperty::Opacity, f64::NAN),
        kf("px", 0, KeyframeProperty::PanX, f64::INFINITY),
        kf("py", 0, KeyframeProperty::PanY, f64::NEG_INFINITY),
        kf("r", 0, KeyframeProperty::Rotation, f64::NAN),
        kf("cx", 0, KeyframeProperty::CropX, f64::NAN),
        kf("cy", 0, KeyframeProperty::CropY, f64::NAN),
        kf("cw", 0, KeyframeProperty::CropWidth, f64::NAN),
        kf("ch", 0, KeyframeProperty::CropHeight, f64::NAN),
        kf("b", 0, KeyframeProperty::BlurRadius, f64::NAN),
    ];

    let resolved = resolve_smooth_zoom_transform(&bad_kfs, &base, 0.0);
    let blur = evaluate_blur_radius_at_ms_with_fps(&bad_kfs, &[], 0.0, None);

    println!(
        "SCENARIO2 blur={blur:?} zoom={} opacity={} pan=({},{}) rot={} crop=({},{},{},{})",
        resolved.zoom,
        resolved.opacity,
        resolved.pan_x,
        resolved.pan_y,
        resolved.rotation_deg,
        resolved.crop_x,
        resolved.crop_y,
        resolved.crop_width,
        resolved.crop_height
    );

    assert_eq!(
        blur,
        Some(0.0),
        "非有限ぼかし強度が 0.0 へ正規化されていません: {blur:?}"
    );
    assert_eq!(resolved.zoom, base.zoom);
    assert_eq!(resolved.opacity, base.opacity);
    assert_eq!(resolved.pan_x, base.pan_x);
    assert_eq!(resolved.pan_y, base.pan_y);
    assert_eq!(resolved.rotation_deg, base.rotation_deg);
    assert_eq!(resolved.crop_x, base.crop_x);
    assert_eq!(resolved.crop_y, base.crop_y);
    assert_eq!(resolved.crop_width, base.crop_width);
    assert_eq!(resolved.crop_height, base.crop_height);
}

#[test]
fn scenario_3_valid_linear_interpolation_is_unchanged() {
    let kfs = vec![
        kf("k0", 0, KeyframeProperty::Zoom, 1.0),
        kf("k1", 1_000, KeyframeProperty::Zoom, 3.0),
        kf("b0", 0, KeyframeProperty::BlurRadius, 2.0),
        kf("b1", 1_000, KeyframeProperty::BlurRadius, 10.0),
    ];

    let mid_zoom = evaluate_keyframes_at_ms_f64_with_fps(&kfs, KeyframeProperty::Zoom, 500.0, None);
    let mid_blur = evaluate_blur_radius_at_ms_with_fps(&kfs, &[], 500.0, None);

    println!("SCENARIO3 mid_zoom={mid_zoom:?} mid_blur={mid_blur:?}");
    assert_eq!(mid_zoom, Some(2.0));
    assert_eq!(mid_blur, Some(6.0));
}
