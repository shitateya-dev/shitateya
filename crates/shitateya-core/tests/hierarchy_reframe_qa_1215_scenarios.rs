//! 利用者シナリオ検証（Issue #1215）:
//! 親子連動変形と縦横比変換に、循環・欠損・怪しい文字・極端値・非有限値・負のゼロ・
//! 異常な解像度や字幕設定が混ざっても、パニック・非有限出力・順序ゆらぎなく、
//! 通常入力の出力を変えずに安全へ収まることを検証する。
//! 仕様正本: `docs/system/scenarios/hierarchy-reframe-qa-1215.md`
//!
//! 超越関数（sin / cos）を含む出力のベースライン照合は raw ビット固定ではなく
//! 1e-5 以内の許容誤差比較とし、整数・JSON 文字列のみ厳密一致とする。

use std::collections::BTreeMap;

use shitateya_core::features::timeline::domain::transform_hierarchy::{
    bake_reparent_transform_at_ms, bake_unparent_transform_at_ms,
    compensate_anchor_change_preserving_visual, detect_parent_cycle,
    evaluate_world_transform_at_ms, validate_anchor_coords, BakedHierarchyTransform,
    ClipTransformHierarchySpec, ResolvedClipHierarchy, ResolvedHierarchyAncestor,
    WorldTransformEvaluation,
};
use shitateya_core::features::timeline::domain::{
    build_reframed_sequence_for_variant, build_variant_output_filename, ClipColorAdjustment,
    ClipTransform, GapPolicy, ImageSequenceClipSpec, KeyframeProperty, KeyframeSpec, RationalFps,
    SpeedRampSegment, SpeedRampSpec, SubtitleCue, SubtitlePosition, SubtitleStyle, TimelineClip,
    TimelineSequence, TrackKind, VideoAspectReframeMode, VideoVariantTargetSpec,
    BLUR_FILL_TRACK_ID, MAX_SUBTITLE_LETTER_SPACING, MIN_SUBTITLE_LETTER_SPACING,
};

const TOLERANCE: f64 = 1e-5;

// ---------------------------------------------------------------------------
// 共通補助
// ---------------------------------------------------------------------------

fn is_clean(v: f64) -> bool {
    v.is_finite() && !(v == 0.0 && v.is_sign_negative())
}

fn assert_clean(label: &str, values: &[f64]) {
    for (i, v) in values.iter().enumerate() {
        assert!(
            is_clean(*v),
            "{label}: 値[{i}] が非有限または負のゼロです（{v:?} / bits={:#018x}）",
            v.to_bits()
        );
    }
}

fn assert_close(label: &str, actual: &[f64], expected: &[f64]) {
    assert_eq!(actual.len(), expected.len(), "{label}: 値の個数が違います");
    for (i, (a, e)) in actual.iter().zip(expected).enumerate() {
        assert!(
            (a - e).abs() <= TOLERANCE * (1.0 + e.abs()),
            "{label}: 値[{i}] が許容誤差 {TOLERANCE} を超えて違います（実際 {a} / 期待 {e}）"
        );
    }
}

fn bits(values: &[f64]) -> Vec<u64> {
    values.iter().map(|v| v.to_bits()).collect()
}

fn eval_values(e: &WorldTransformEvaluation) -> Vec<f64> {
    vec![
        e.world_matrix.a,
        e.world_matrix.b,
        e.world_matrix.tx,
        e.world_matrix.ty,
        e.world_transform.pan_x,
        e.world_transform.pan_y,
        e.world_transform.zoom,
        e.world_transform.rotation_deg,
        e.world_anchor_px.0,
        e.world_anchor_px.1,
        e.continuous_rotation_deg,
        e.world_center_px.0,
        e.world_center_px.1,
    ]
}

fn eval_all_values(e: &WorldTransformEvaluation) -> Vec<f64> {
    let mut v = eval_values(e);
    v.extend([
        e.world_transform.crop_x,
        e.world_transform.crop_y,
        e.world_transform.crop_width,
        e.world_transform.crop_height,
        e.world_transform.opacity,
    ]);
    v
}

fn baked_values(b: &BakedHierarchyTransform) -> Vec<f64> {
    let mut v = vec![
        b.transform.pan_x,
        b.transform.pan_y,
        b.transform.zoom,
        b.transform.rotation_deg,
        b.transform.crop_x,
        b.transform.crop_y,
        b.transform.crop_width,
        b.transform.crop_height,
        b.transform.opacity,
    ];
    v.extend(b.keyframes.iter().map(|k| k.value));
    v
}

fn baked_baseline_values(b: &BakedHierarchyTransform) -> Vec<f64> {
    let mut v = vec![
        b.transform.pan_x,
        b.transform.pan_y,
        b.transform.zoom,
        b.transform.rotation_deg,
    ];
    v.extend(b.keyframes.iter().map(|k| k.value));
    v
}

fn ancestor(id: &str, tr: ClipTransform, ax: f64, ay: f64) -> ResolvedHierarchyAncestor {
    ResolvedHierarchyAncestor {
        clip_id: id.to_string(),
        start_ms: 0,
        duration_ms: 2000,
        transform: tr,
        keyframes: Vec::new(),
        anchor_x: ax,
        anchor_y: ay,
    }
}

fn tr(pan_x: f64, pan_y: f64, zoom: f64, rotation_deg: f64) -> ClipTransform {
    ClipTransform {
        pan_x,
        pan_y,
        zoom,
        rotation_deg,
        ..ClipTransform::default()
    }
}

fn kf(id: &str, property: KeyframeProperty, time_ms: u32, value: f64) -> KeyframeSpec {
    KeyframeSpec {
        id: id.to_string(),
        property,
        time_ms,
        value,
        easing: Default::default(),
    }
}

fn err_text<T>(r: Result<T, shitateya_core::features::timeline::domain::TimelineError>) -> String {
    match r {
        Ok(_) => String::new(),
        Err(e) => e.to_string(),
    }
}

/// 案内文に不正文字が素のまま出ておらず、長さも抑えられていること。
fn assert_message_is_safe(label: &str, msg: &str) {
    assert!(
        !msg.is_empty(),
        "{label}: 案内文が空です（拒否されていません）"
    );
    assert!(
        !msg.chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{FEFF}')),
        "{label}: 案内文に制御文字・行区切り・BOM が素のまま含まれています: {msg:?}"
    );
    assert!(
        msg.chars().count() <= 400,
        "{label}: 案内文が長すぎます（{} 文字）",
        msg.chars().count()
    );
}

// ---------------------------------------------------------------------------
// シナリオ 1：循環・欠損・重複・怪しい ID
// ---------------------------------------------------------------------------

#[test]
fn scenario_1_parent_selection_rejects_cycles_and_unsafe_ids() {
    // 1. 自己参照・2 段・3 段・祖先側の既存ループ・空白違い
    assert!(detect_parent_cycle("a", "a", |_| None).is_err());
    assert!(detect_parent_cycle("a", " a\t", |_| None).is_err());
    let two = detect_parent_cycle("a", "b", |id| (id == "b").then_some("a"));
    assert!(err_text(two).contains("循環"));
    let three = detect_parent_cycle("c", "a", |id| match id {
        "a" => Some("b"),
        "b" => Some("c"),
        _ => None,
    });
    assert!(err_text(three).contains("循環経路"));
    let preexisting_loop = detect_parent_cycle("c", "p", |id| match id {
        "p" => Some("q"),
        "q" => Some("p"),
        _ => None,
    });
    assert!(err_text(preexisting_loop).contains("循環"));

    // 2. 異なる祖先 64 段は受理、65 段以上で上限案内、途中ID繰り返しは循環案内
    let ids64: Vec<String> = (0..64).map(|i| format!("n{i}")).collect();
    let ok64 = detect_parent_cycle("child", "n0", |id| {
        ids64
            .iter()
            .position(|x| x == id)
            .and_then(|i| ids64.get(i + 1))
            .map(String::as_str)
    });
    assert!(ok64.is_ok(), "異なる祖先 64 段は受理されるべき: {ok64:?}");
    let ids65: Vec<String> = (0..65).map(|i| format!("n{i}")).collect();
    let err65 = detect_parent_cycle("child", "n0", |id| {
        ids65
            .iter()
            .position(|x| x == id)
            .and_then(|i| ids65.get(i + 1))
            .map(String::as_str)
    });
    assert!(err_text(err65).contains("64"), "65 段は上限案内であるべき");
    let repeated = detect_parent_cycle("c", "p", |id| match id {
        "p" => Some("q"),
        "q" => Some("q"),
        _ => None,
    });
    assert!(err_text(repeated).contains("循環"));
    // 空同士は自己循環ではなく ID 安全性案内
    assert!(err_text(detect_parent_cycle("", "", |_| None)).contains("空"));
    // 探索関数が返す祖先 ID の安全性検証
    assert_message_is_safe(
        "祖先 ID 制御文字",
        &err_text(detect_parent_cycle("child", "p", |id| {
            (id == "p").then_some("bad\u{0007}anc")
        })),
    );

    let ctrl_64 = "\u{0007}".repeat(64);
    let long_a = "a".repeat(200);
    let long_b = "b".repeat(200);
    let long_cycle = detect_parent_cycle(&long_a, &long_b, |id| {
        (id == long_b).then_some(long_a.as_str())
    });
    assert_message_is_safe("長尺 200 文字循環", &err_text(long_cycle));
    let long_self = detect_parent_cycle(&long_a, &long_a, |_| None);
    assert_message_is_safe("長尺 200 文字自己循環", &err_text(long_self));

    // 3. 怪しい ID（子・親のどちら側でも、仕様の検証でも拒否）
    let long = "x".repeat(257);
    let bad_ids: Vec<(&str, String)> = vec![
        ("空文字", String::new()),
        ("空白のみ", " \t ".to_string()),
        ("BOM のみ", "\u{FEFF}".to_string()),
        ("BOM 混入", "clip\u{FEFF}a".to_string()),
        ("ゼロ幅文字", "clip\u{200B}a".to_string()),
        ("双方向制御文字", "clip\u{202E}a".to_string()),
        ("制御文字", "clip\u{0007}a".to_string()),
        ("制御文字 64 連続", ctrl_64),
        ("改行混入", "clip\na".to_string()),
        ("末尾改行", "clip\n".to_string()),
        ("DEL", "clip\u{007F}".to_string()),
        ("NEL", "clip\u{0085}a".to_string()),
        ("行区切り U+2028", "clip\u{2028}a".to_string()),
        ("段落区切り U+2029", "clip\u{2029}a".to_string()),
        ("257 文字", long),
    ];
    for (name, bad) in &bad_ids {
        let as_parent = detect_parent_cycle("child_ok", bad, |_| None);
        assert_message_is_safe(&format!("親側 {name}"), &err_text(as_parent));
        let as_child = detect_parent_cycle(bad, "parent_ok", |_| None);
        assert_message_is_safe(&format!("子側 {name}"), &err_text(as_child));
        let spec = ClipTransformHierarchySpec {
            parent_clip_id: Some(bad.clone()),
            ..ClipTransformHierarchySpec::default()
        };
        assert_message_is_safe(&format!("仕様検証 {name}"), &err_text(spec.validate()));
    }
    let good_ids = ["クリップ_1-A", "a", &"y".repeat(256), "  pad  "];
    for good in good_ids {
        assert!(
            detect_parent_cycle("child_ok", good, |_| None).is_ok(),
            "通常の ID が拒否されました: {good:?}"
        );
        let spec = ClipTransformHierarchySpec {
            parent_clip_id: Some(good.to_string()),
            ..ClipTransformHierarchySpec::default()
        };
        assert!(spec.validate().is_ok());
    }

    // 4. 親が見つからない（鎖の先が無い）場合は循環ではない
    assert!(detect_parent_cycle("a", "missing_parent", |_| None).is_ok());

    // 5. 支点の検証
    for bad in [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        2.000_000_1,
        -2.5,
    ] {
        assert!(validate_anchor_coords(bad, 0.0).is_err(), "x={bad}");
        assert!(validate_anchor_coords(0.0, bad).is_err(), "y={bad}");
    }
    for good in [-0.0, 0.0, 2.0, -2.0, 0.5] {
        assert!(validate_anchor_coords(good, good).is_ok(), "good={good}");
    }
}

// ---------------------------------------------------------------------------
// シナリオ 2：極端値でも有限・決定的
// ---------------------------------------------------------------------------

fn evaluate_uniform(val: f64, canvas: (u32, u32), fps: u32) -> WorldTransformEvaluation {
    let mut local_tr = tr(val, val, val, val);
    local_tr.crop_x = val;
    local_tr.crop_y = val;
    local_tr.crop_width = val;
    local_tr.crop_height = val;
    local_tr.opacity = val;
    let anc = ResolvedHierarchyAncestor {
        clip_id: "parent".to_string(),
        start_ms: 0,
        duration_ms: 2000,
        transform: tr(val, val, val, val),
        keyframes: vec![
            kf("k2", KeyframeProperty::Zoom, 1000, val),
            kf("k1", KeyframeProperty::Zoom, 0, val),
            kf("k1dup", KeyframeProperty::Zoom, 0, val),
        ],
        anchor_x: val,
        anchor_y: val,
    };
    let hierarchy = ResolvedClipHierarchy {
        anchor_x: val,
        anchor_y: val,
        ancestors: vec![anc],
    };
    evaluate_world_transform_at_ms(&local_tr, &hierarchy, val, canvas.0, canvas.1, fps)
}

#[test]
fn scenario_2_extreme_values_stay_finite_clean_and_deterministic() {
    let vals = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::MAX,
        f64::MIN,
        -0.0,
        0.0,
        1e-300,
        -1e300,
        1e300,
    ];
    let canvases = [
        (0, 0),
        (1, 1),
        (1920, 1080),
        (u32::MAX, u32::MAX),
        (u32::MAX, 1),
    ];
    for &val in &vals {
        for &canvas in &canvases {
            for fps in [0u32, 30] {
                let first = eval_all_values(&evaluate_uniform(val, canvas, fps));
                assert_clean(
                    &format!("極端値 {val:?} / キャンバス {canvas:?} / fps={fps}"),
                    &first,
                );
                let second = eval_all_values(&evaluate_uniform(val, canvas, fps));
                assert_eq!(bits(&first), bits(&second), "同じ入力で結果が揺らぎました");
            }
        }
    }

    // 負のゼロ（位置・回転・支点）が出力へ漏れない
    let neg_zero_hierarchy = ResolvedClipHierarchy {
        anchor_x: -0.0,
        anchor_y: -0.0,
        ancestors: vec![ancestor("p", tr(-0.0, -0.0, 1.0, -0.0), -0.0, -0.0)],
    };
    for time in [-0.0, 0.0, 500.0] {
        let e = evaluate_world_transform_at_ms(
            &tr(-0.0, -0.0, 1.0, -0.0),
            &neg_zero_hierarchy,
            time,
            1920,
            1080,
            30,
        );
        assert_clean("負のゼロ入力", &eval_values(&e));
    }

    // 許容範囲外は端の値と同じ結果に収まる（支点 ±2、位置 ±4、回転 ±3600、拡大率 0.01〜20）
    let hier = |ax: f64, ay: f64| ResolvedClipHierarchy {
        anchor_x: ax,
        anchor_y: ay,
        ancestors: vec![ancestor("p", tr(0.1, 0.1, 1.2, 15.0), 0.0, 0.0)],
    };
    let at = |t: &ClipTransform, h: &ResolvedClipHierarchy| {
        bits(&eval_values(&evaluate_world_transform_at_ms(
            t, h, 500.0, 1920, 1080, 30,
        )))
    };
    let base = tr(0.1, -0.1, 1.1, 20.0);
    assert_eq!(at(&base, &hier(1.0e6, -1.0e6)), at(&base, &hier(2.0, -2.0)));
    assert_eq!(
        at(&tr(1.0e6, -1.0e6, 1.1, 20.0), &hier(0.0, 0.0)),
        at(&tr(4.0, -4.0, 1.1, 20.0), &hier(0.0, 0.0))
    );
    assert_eq!(
        at(&tr(0.1, 0.1, 1.1, 1.0e9), &hier(0.0, 0.0)),
        at(&tr(0.1, 0.1, 1.1, 3600.0), &hier(0.0, 0.0))
    );
    assert_eq!(
        at(&tr(0.1, 0.1, 1.0e6, 0.0), &hier(0.0, 0.0)),
        at(&tr(0.1, 0.1, 20.0, 0.0), &hier(0.0, 0.0))
    );
    for z in [0.0, -3.0, 1e-9] {
        assert_eq!(
            at(&tr(0.1, 0.1, z, 0.0), &hier(0.0, 0.0)),
            at(&tr(0.1, 0.1, 0.01, 0.0), &hier(0.0, 0.0))
        );
    }

    // 祖先が 65 段以上でも、最も近い 64 段だけで評価する
    let many: Vec<ResolvedHierarchyAncestor> = (0..200)
        .map(|i| {
            let f = f64::from(i);
            ancestor(
                &format!("a{i}"),
                tr(0.001 * f, -0.0005 * f, 1.0 + 0.001 * (f % 7.0), 0.5 * f),
                0.01,
                -0.01,
            )
        })
        .collect();
    let near64 = many[many.len() - 64..].to_vec();
    let eval_with = |ancestors: Vec<ResolvedHierarchyAncestor>| {
        let h = ResolvedClipHierarchy {
            anchor_x: 0.02,
            anchor_y: 0.03,
            ancestors,
        };
        bits(&eval_values(&evaluate_world_transform_at_ms(
            &base, &h, 500.0, 1920, 1080, 30,
        )))
    };
    assert_eq!(eval_with(many), eval_with(near64));

    // 全段が最小拡大率でも有限値を返す
    let tiny: Vec<ResolvedHierarchyAncestor> = (0..10)
        .map(|i| ancestor(&format!("t{i}"), tr(0.0, 0.0, 0.01, 0.0), 0.0, 0.0))
        .collect();
    let h = ResolvedClipHierarchy {
        anchor_x: 0.0,
        anchor_y: 0.0,
        ancestors: tiny,
    };
    let e = evaluate_world_transform_at_ms(&base, &h, 500.0, 1920, 1080, 30);
    assert_clean("全段最小拡大率", &eval_values(&e));
}

// ---------------------------------------------------------------------------
// シナリオ 3：付け替え・解除・支点変更の焼き込み
// ---------------------------------------------------------------------------

fn bake_fixture() -> (
    ClipTransform,
    Vec<KeyframeSpec>,
    ResolvedClipHierarchy,
    Vec<ResolvedHierarchyAncestor>,
) {
    let base = tr(0.1, -0.05, 0.8, 20.0);
    let keyframes = vec![
        kf("kz0", KeyframeProperty::Zoom, 0, 1.0),
        kf("kz1", KeyframeProperty::Zoom, 1000, 1.5),
        kf("kx", KeyframeProperty::PanX, 200, 0.2),
        kf("kr", KeyframeProperty::Rotation, 1000, 45.0),
        kf("ko", KeyframeProperty::Opacity, 500, 0.5),
    ];
    let current = ResolvedClipHierarchy {
        anchor_x: 0.1,
        anchor_y: -0.05,
        ancestors: vec![ancestor("p", tr(0.2, 0.1, 1.5, 30.0), 0.05, 0.05)],
    };
    let new_parent = vec![ancestor("q", tr(-0.1, 0.05, 0.7, -15.0), 0.0, 0.0)];
    (base, keyframes, current, new_parent)
}

fn assert_keyframes_shape(label: &str, before: &[KeyframeSpec], after: &[KeyframeSpec]) {
    assert_eq!(
        before.len(),
        after.len(),
        "{label}: キーフレーム本数が変わりました"
    );
    for (b, a) in before.iter().zip(after) {
        assert_eq!(b.id, a.id, "{label}: キーフレーム ID / 順序");
        assert_eq!(b.time_ms, a.time_ms, "{label}: キーフレーム時刻");
        assert_eq!(b.property, a.property, "{label}: キーフレーム対象");
    }
}

#[test]
fn scenario_3_bake_keeps_visual_and_survives_abnormal_times_and_singular_parent() {
    let (base, keyframes, current, new_parent) = bake_fixture();
    let no_kf: Vec<KeyframeSpec> = Vec::new();

    // 1. 通常時刻：画面上の見た目を保つ（キーフレームなし）
    let identity = ResolvedClipHierarchy {
        anchor_x: current.anchor_x,
        anchor_y: current.anchor_y,
        ancestors: Vec::new(),
    };
    let original = evaluate_world_transform_at_ms(&base, &current, 500.0, 1920, 1080, 30);
    let unparented =
        bake_unparent_transform_at_ms(0, 2000, &base, &no_kf, &current, 500.0, 1920, 1080, 30)
            .expect("連動解除");
    let after =
        evaluate_world_transform_at_ms(&unparented.transform, &identity, 500.0, 1920, 1080, 30);
    assert_close(
        "連動解除の見た目維持",
        &eval_values(&after)[..4],
        &eval_values(&original)[..4],
    );

    let reparented = bake_reparent_transform_at_ms(
        0,
        2000,
        &base,
        &no_kf,
        &current,
        &new_parent,
        500.0,
        1920,
        1080,
        30,
    )
    .expect("親付け替え");
    let new_hier = ResolvedClipHierarchy {
        anchor_x: current.anchor_x,
        anchor_y: current.anchor_y,
        ancestors: new_parent.clone(),
    };
    let after =
        evaluate_world_transform_at_ms(&reparented.transform, &new_hier, 500.0, 1920, 1080, 30);
    assert_close(
        "親付け替えの見た目維持",
        &eval_values(&after)[..4],
        &eval_values(&original)[..4],
    );

    let solo = ResolvedClipHierarchy {
        anchor_x: 0.1,
        anchor_y: -0.05,
        ancestors: Vec::new(),
    };
    let moved = ResolvedClipHierarchy {
        anchor_x: -0.2,
        anchor_y: 0.15,
        ancestors: Vec::new(),
    };
    let compensated = compensate_anchor_change_preserving_visual(
        0, 2000, &base, &no_kf, 0.1, -0.05, -0.2, 0.15, 500.0, 1920, 1080, 30,
    )
    .expect("支点変更");
    let before = evaluate_world_transform_at_ms(&base, &solo, 500.0, 1920, 1080, 30);
    let after =
        evaluate_world_transform_at_ms(&compensated.transform, &moved, 500.0, 1920, 1080, 30);
    assert_close(
        "支点変更の見た目維持",
        &eval_values(&after)[..4],
        &eval_values(&before)[..4],
    );

    // キーフレームは本数・ID・時刻・順序・対象を保つ
    let with_kf =
        bake_unparent_transform_at_ms(0, 2000, &base, &keyframes, &current, 500.0, 1920, 1080, 30)
            .expect("キーフレーム付き解除");
    assert_keyframes_shape("解除", &keyframes, &with_kf.keyframes);
    let opacity_before = keyframes.iter().find(|k| k.id == "ko").map(|k| k.value);
    let opacity_after = with_kf
        .keyframes
        .iter()
        .find(|k| k.id == "ko")
        .map(|k| k.value);
    assert_eq!(
        opacity_before, opacity_after,
        "不透明度キーフレームは変更されない"
    );

    // 2. 異常な時刻・尺 0・fps=0：非有限時刻は 0ms 退避（#1141）、有限範囲外は端へ収束
    let zero_u =
        bake_unparent_transform_at_ms(0, 2000, &base, &keyframes, &current, 0.0, 1920, 1080, 30)
            .expect("基準 0ms 解除");
    let zero_r = bake_reparent_transform_at_ms(
        0,
        2000,
        &base,
        &keyframes,
        &current,
        &new_parent,
        0.0,
        1920,
        1080,
        30,
    )
    .expect("基準 0ms 付け替え");
    let zero_c = compensate_anchor_change_preserving_visual(
        0, 2000, &base, &keyframes, 0.1, -0.05, -0.2, 0.15, 0.0, 1920, 1080, 30,
    )
    .expect("基準 0ms 支点変更");
    for nf in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let u =
            bake_unparent_transform_at_ms(0, 2000, &base, &keyframes, &current, nf, 1920, 1080, 30)
                .expect("解除");
        let r = bake_reparent_transform_at_ms(
            0,
            2000,
            &base,
            &keyframes,
            &current,
            &new_parent,
            nf,
            1920,
            1080,
            30,
        )
        .expect("付け替え");
        let c = compensate_anchor_change_preserving_visual(
            0, 2000, &base, &keyframes, 0.1, -0.05, -0.2, 0.15, nf, 1920, 1080, 30,
        )
        .expect("支点変更");
        assert_eq!(u, zero_u, "非有限時刻 {nf:?} の解除は 0ms と一致");
        assert_eq!(r, zero_r, "非有限時刻 {nf:?} の付け替えは 0ms と一致");
        assert_eq!(c, zero_c, "非有限時刻 {nf:?} の支点変更は 0ms と一致");
    }
    let abnormal = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        -1.0e9,
        1.0e9,
        f64::MAX,
        f64::MIN,
        -0.0,
        5.0e5,
    ];
    for &t in &abnormal {
        for duration in [0u32, 2000] {
            for fps in [0u32, 30] {
                let a = bake_unparent_transform_at_ms(
                    0, duration, &base, &keyframes, &current, t, 1920, 1080, fps,
                )
                .unwrap_or_else(|e| panic!("解除 t={t:?}: {e}"));
                assert_clean(
                    &format!("解除 t={t:?} d={duration} fps={fps}"),
                    &baked_values(&a),
                );
                let b = bake_reparent_transform_at_ms(
                    0,
                    duration,
                    &base,
                    &keyframes,
                    &current,
                    &new_parent,
                    t,
                    1920,
                    1080,
                    fps,
                )
                .unwrap_or_else(|e| panic!("付け替え t={t:?}: {e}"));
                assert_clean(
                    &format!("付け替え t={t:?} d={duration} fps={fps}"),
                    &baked_values(&b),
                );
                let c = compensate_anchor_change_preserving_visual(
                    0, duration, &base, &keyframes, 0.1, -0.05, -0.2, 0.15, t, 1920, 1080, fps,
                )
                .unwrap_or_else(|e| panic!("支点変更 t={t:?}: {e}"));
                assert_clean(
                    &format!("支点変更 t={t:?} d={duration} fps={fps}"),
                    &baked_values(&c),
                );
            }
        }
    }
    let at_end =
        bake_unparent_transform_at_ms(0, 2000, &base, &keyframes, &current, 2000.0, 1920, 1080, 30)
            .expect("終端");
    let beyond =
        bake_unparent_transform_at_ms(0, 2000, &base, &keyframes, &current, 1.0e9, 1920, 1080, 30)
            .expect("終端超過");
    assert_eq!(bits(&baked_values(&at_end)), bits(&baked_values(&beyond)));

    // 負のゼロを含む元データでも出力に負のゼロを残さない
    let neg_base = tr(-0.0, -0.0, 1.0, -0.0);
    let neg_kfs = vec![
        kf("n1", KeyframeProperty::PanX, 0, -0.0),
        kf("n2", KeyframeProperty::Rotation, 0, -0.0),
        kf("n3", KeyframeProperty::PanY, 0, -0.0),
        kf("n4", KeyframeProperty::Opacity, 0, -0.0),
    ];
    let neg_hier = ResolvedClipHierarchy {
        anchor_x: -0.0,
        anchor_y: -0.0,
        ancestors: Vec::new(),
    };
    let neg =
        bake_unparent_transform_at_ms(0, 2000, &neg_base, &neg_kfs, &neg_hier, 0.0, 1920, 1080, 30)
            .expect("負のゼロ");
    assert_clean("負のゼロ入力の焼き込み", &baked_values(&neg));

    // 祖先と子で異なる尺の独立クランプ
    let mut short_anc = ancestor("p_short", tr(0.0, 0.0, 1.0, 0.0), 0.0, 0.0);
    short_anc.duration_ms = 500;
    short_anc.keyframes = vec![
        kf("pa0", KeyframeProperty::PanX, 0, 0.0),
        kf("pa1", KeyframeProperty::PanX, 500, 0.4),
    ];
    let diff_dur_hier = ResolvedClipHierarchy {
        anchor_x: 0.0,
        anchor_y: 0.0,
        ancestors: vec![short_anc],
    };
    let child_1000 = bake_unparent_transform_at_ms(
        0,
        2000,
        &tr(0.0, 0.0, 1.0, 0.0),
        &no_kf,
        &diff_dur_hier,
        1000.0,
        1920,
        1080,
        30,
    )
    .expect("異なる尺");
    assert_close(
        "祖先尺で独立クランプ",
        &[child_1000.transform.pan_x],
        &[0.4],
    );

    // 3. 累積拡大率が実質 0（det <= 1e-12）の新しい親：TS と同じ案内文で拒否
    let singular: Vec<ResolvedHierarchyAncestor> = (0..5)
        .map(|i| ancestor(&format!("s{i}"), tr(0.0, 0.0, 0.01, 0.0), 0.0, 0.0))
        .collect();
    let refused = bake_reparent_transform_at_ms(
        0, 2000, &base, &keyframes, &current, &singular, 500.0, 1920, 1080, 30,
    );
    let message = err_text(refused);
    assert!(
        message.contains("親クリップの拡大率が 0 のためローカル座標へ変換できません"),
        "縮退した親への付け替え案内が不正確です: {message}"
    );
}

// ---------------------------------------------------------------------------
// シナリオ 4：通常の親子変形は変更前（origin/main）と同じ結果
// ---------------------------------------------------------------------------

fn hierarchy_baseline_values() -> Vec<f64> {
    let (base, keyframes, current, new_parent) = bake_fixture();
    let child_local = tr(0.2, 0.1, 0.85, -12.0);
    let hierarchy = ResolvedClipHierarchy {
        anchor_x: -0.1,
        anchor_y: 0.15,
        ancestors: vec![ancestor("parent", tr(0.12, -0.05, 1.4, 25.0), 0.08, -0.04)],
    };
    let mut values = eval_values(&evaluate_world_transform_at_ms(
        &child_local,
        &hierarchy,
        500.0,
        1920,
        1080,
        30,
    ));
    let unparent =
        bake_unparent_transform_at_ms(0, 2000, &base, &keyframes, &current, 500.0, 1920, 1080, 30)
            .expect("基準: 連動解除");
    values.extend(baked_baseline_values(&unparent));
    let reparent = bake_reparent_transform_at_ms(
        0,
        2000,
        &base,
        &keyframes,
        &current,
        &new_parent,
        500.0,
        1920,
        1080,
        30,
    )
    .expect("基準: 親付け替え");
    values.extend(baked_baseline_values(&reparent));
    let anchor = compensate_anchor_change_preserving_visual(
        0, 2000, &base, &keyframes, 0.1, -0.05, -0.2, 0.15, 500.0, 1920, 1080, 30,
    )
    .expect("基準: 支点変更");
    values.extend(baked_baseline_values(&anchor));
    values
}

/// 変更前の `origin/main` で採取した通常階層の出力（超越関数を含むため 1e-5 の許容誤差で比較）。
const HIERARCHY_BASELINE: &[f64] = &[
    1.159_500_377_094_429_9,
    0.267_691_754_669_199_37,
    699.268_942_799_811_3,
    137.724_734_674_186_72,
    0.364_202_574_374_901_7,
    0.127_522_902_476_098_3,
    1.19,
    13.0,
    1_393.278_806_141_270_5,
    814.166_978_866_998_1,
    13.0,
    1_659.268_942_799_811_2,
    677.724_734_674_186_7,
    0.437_043_215_851_498_7,
    0.170_096_189_430_234_2,
    1.874_999_999_999_999_8,
    75.0,
    1.499_999_999_999_999_8,
    2.249_999_999_999_999_6,
    0.437_043_215_851_498_7,
    75.0,
    0.5,
    0.716_085_175_246_857_7,
    0.518_728_300_951_051,
    2.678_571_428_571_428_4,
    90.0,
    2.142_857_142_857_143,
    3.214_285_714_285_714_4,
    0.716_085_175_246_857_6,
    90.0,
    0.5,
    -0.164_601_934_049_313_56,
    -0.344_627_825_494_394_7,
    1.25,
    45.0,
    1.0,
    1.5,
    -0.164_601_934_049_313_56,
    45.0,
    0.5,
];

#[test]
fn scenario_4_normal_hierarchy_matches_origin_main_baseline() {
    let actual = hierarchy_baseline_values();
    assert!(
        actual.len() == HIERARCHY_BASELINE.len(),
        "基準値が未登録または個数不一致です。採取値: {actual:?}"
    );
    assert_close("通常階層の基準一致", &actual, HIERARCHY_BASELINE);
}

// ---------------------------------------------------------------------------
// シナリオ 5：縦横比変換の指定（文字列・解像度）
// ---------------------------------------------------------------------------

fn variant(
    id: &str,
    label: &str,
    width: u32,
    height: u32,
    mode: VideoAspectReframeMode,
    reflow: bool,
) -> VideoVariantTargetSpec {
    VideoVariantTargetSpec {
        id: id.to_string(),
        label: label.to_string(),
        width,
        height,
        reframe_mode: mode,
        output_suffix: "sfx".to_string(),
        subtitle_safe_reflow: reflow,
    }
}

fn clip(id: &str, transform: ClipTransform) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: format!("Clip {id}"),
        source_path: "/tmp/sample.mp4".to_string(),
        start_ms: 0,
        duration_ms: 2000,
        source_in_ms: 0,
        transform,
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn subtitle(id: &str, text: &str, style: SubtitleStyle) -> SubtitleCue {
    SubtitleCue {
        id: id.to_string(),
        start_ms: 0,
        end_ms: 2000,
        text: text.to_string(),
        style,
        karaoke: None,
    }
}

fn master(
    width: u32,
    height: u32,
    clips: Vec<TimelineClip>,
    cues: Vec<SubtitleCue>,
) -> TimelineSequence {
    let mut seq = TimelineSequence::default_studio_layout("proj_1215".to_string(), 1920, 1080, 30);
    seq.width = width;
    seq.height = height;
    seq.tracks[0].clips = clips;
    seq.tracks[2].subtitle_cues = cues;
    seq
}

#[test]
fn scenario_5_reframe_request_strings_and_resolutions_are_guarded() {
    // 1. 変換方式の文字列
    let accepted = [
        (" Cover ", VideoAspectReframeMode::CoverCrop),
        ("BLUR_FILL", VideoAspectReframeMode::BlurFill),
        (
            "\u{3000}contain\u{00A0}",
            VideoAspectReframeMode::ContainLetterbox,
        ),
        ("\u{FEFF}blur", VideoAspectReframeMode::BlurFill),
        ("cover_crop\u{2028}", VideoAspectReframeMode::CoverCrop),
        (
            "\u{2029}\tcontain_letterbox\n",
            VideoAspectReframeMode::ContainLetterbox,
        ),
    ];
    for (raw, expected) in accepted {
        assert_eq!(
            VideoAspectReframeMode::parse_key(raw).ok(),
            Some(expected),
            "受理されるべき方式文字列: {raw:?}"
        );
    }
    let long_key = "x".repeat(10_000);
    let ctrl_key_64 = "\u{0007}".repeat(64);
    let rejected = [
        "co\u{0007}ver",
        "cov\u{FEFF}er",
        "cover\nblur",
        "co\u{2028}ver",
        "",
        "   ",
        "zoom",
        long_key.as_str(),
        ctrl_key_64.as_str(),
    ];
    for raw in rejected {
        let msg = err_text(VideoAspectReframeMode::parse_key(raw));
        assert_message_is_safe(
            &format!("方式 {:?}", raw.chars().take(12).collect::<String>()),
            &msg,
        );
        assert!(
            msg.contains("cover_crop") && msg.contains("blur_fill"),
            "対応方式の一覧がありません: {msg}"
        );
    }

    // 2. 配信先の ID・ラベル
    let mode = VideoAspectReframeMode::BlurFill;
    let long_129 = "L".repeat(129);
    let bad_texts = [
        String::new(),
        "  ".to_string(),
        "\u{FEFF}".to_string(),
        "a\u{0007}b".to_string(),
        "a\u{2028}b".to_string(),
        "a\u{2029}b".to_string(),
        "a\n".to_string(),
        "\ra".to_string(),
        "a\u{2028}".to_string(),
        "a\u{0085}".to_string(),
        "a\u{200B}b".to_string(),
        "a\u{202E}b".to_string(),
        "a\u{FEFF}b".to_string(),
        long_129,
    ];
    for bad in &bad_texts {
        assert!(
            variant(bad, "ok", 1080, 1920, mode, true)
                .validate()
                .is_err(),
            "ID {bad:?}"
        );
        assert!(
            variant("ok", bad, 1080, 1920, mode, true)
                .validate()
                .is_err(),
            "ラベル {bad:?}"
        );
    }
    assert!(
        variant("shorts_9_16", "ショート 9:16", 1080, 1920, mode, true)
            .validate()
            .is_ok()
    );
    assert!(
        variant(&"i".repeat(128), &"ラ".repeat(128), 1080, 1920, mode, true)
            .validate()
            .is_ok()
    );

    // 3. 解像度の境界
    for (w, h) in [
        (0, 1080),
        (1080, 0),
        (15, 1080),
        (1080, 7681),
        (u32::MAX, 1080),
        (1080, u32::MAX),
    ] {
        assert!(
            variant("a", "b", w, h, mode, true).validate().is_err(),
            "{w}x{h}"
        );
    }
    for (w, h) in [(16, 16), (7680, 7680), (16, 7680), (7680, 16)] {
        assert!(
            variant("a", "b", w, h, mode, true).validate().is_ok(),
            "{w}x{h}"
        );
    }
    let sources = [
        (0, 0),
        (u32::MAX, u32::MAX),
        (16, u32::MAX),
        (u32::MAX, 16),
        (1920, 1080),
    ];
    let targets = [
        (0, 0),
        (u32::MAX, u32::MAX),
        (16, 7680),
        (7680, 16),
        (15, 7681),
        (1080, 1920),
    ];
    let style = SubtitleStyle {
        font_size: 56,
        ..SubtitleStyle::default()
    };
    for (sw, sh) in sources {
        let source = master(
            sw,
            sh,
            vec![clip("c1", ClipTransform::default())],
            vec![subtitle(
                "s1",
                "極端な解像度でも崩れない字幕テキスト",
                style.clone(),
            )],
        );
        for (tw, th) in targets {
            for reframe_mode in [
                VideoAspectReframeMode::CoverCrop,
                VideoAspectReframeMode::BlurFill,
                VideoAspectReframeMode::ContainLetterbox,
            ] {
                let out = build_reframed_sequence_for_variant(
                    &source,
                    &variant("a", "b", tw, th, reframe_mode, true),
                );
                assert!(
                    (16..=7680).contains(&out.width) && out.width.is_multiple_of(2),
                    "{sw}x{sh}->{tw}x{th}"
                );
                assert!(
                    (16..=7680).contains(&out.height) && out.height.is_multiple_of(2),
                    "{sw}x{sh}->{tw}x{th}"
                );
                let cue_style = &out
                    .tracks
                    .iter()
                    .find(|t| t.kind == TrackKind::Subtitle)
                    .expect("字幕トラック")
                    .subtitle_cues[0]
                    .style;
                assert!((8..=240).contains(&cue_style.font_size));
                assert_clean(
                    "極端な解像度の字幕",
                    &[
                        cue_style.outline_width,
                        cue_style.letter_spacing,
                        cue_style.offset_x,
                        cue_style.offset_y,
                    ],
                );
            }
        }
    }

    // 4. 出力ファイル名の部品
    assert_eq!(
        build_variant_output_filename("my-video.mp4", "9x16"),
        "my-video_9x16.mp4"
    );
    assert_eq!(
        build_variant_output_filename("my-video.Mp4", "9x16"),
        "my-video_9x16.mp4"
    );
    assert_eq!(build_variant_output_filename("clip.WeBm", ""), "clip.mp4");
    assert_eq!(
        build_variant_output_filename("製品紹介", "1x1"),
        "製品紹介_1x1.mp4"
    );
    let evil = build_variant_output_filename(
        "a\u{2028}b\u{FEFF}c\u{200B}d\u{202E}e/f\u{0007}g",
        "x\u{2029}y\u{200D}z",
    );
    assert_eq!(evil, "a_b_c_d_e_f_g_x_y_z.mp4");
    assert_eq!(
        build_variant_output_filename("\u{FEFF}", "\u{202E}"),
        "shitateya_export.mp4"
    );
    let long_name = build_variant_output_filename(&"あ".repeat(500), &"い".repeat(500));
    assert_eq!(long_name.chars().count(), 120 + 1 + 120 + ".mp4".len());
    let trim_after_trunc = format!("{}/after", "a".repeat(119));
    assert_eq!(
        build_variant_output_filename(&trim_after_trunc, ""),
        format!("{}.mp4", "a".repeat(119))
    );
    assert_eq!(
        build_variant_output_filename(".\u{3000}name\u{3000}.", ""),
        "name.mp4"
    );
    let fullwidth_trunc = format!("{}\u{3000}end", "b".repeat(119));
    assert_eq!(
        build_variant_output_filename(&fullwidth_trunc, ""),
        format!("{}.mp4", "b".repeat(119))
    );
}

// ---------------------------------------------------------------------------
// シナリオ 6：素材・字幕の異常値、再変換、重複 ID
// ---------------------------------------------------------------------------

fn transform_fields(t: &ClipTransform) -> [f64; 9] {
    [
        t.crop_x,
        t.crop_y,
        t.crop_width,
        t.crop_height,
        t.zoom,
        t.pan_x,
        t.pan_y,
        t.rotation_deg,
        t.opacity,
    ]
}

fn primary_clips(out: &TimelineSequence) -> Vec<&TimelineClip> {
    out.tracks
        .iter()
        .filter(|t| t.id == "v1")
        .flat_map(|t| t.clips.iter())
        .collect()
}

#[test]
fn scenario_6_reframe_sanitizes_clips_subtitles_and_is_idempotent() {
    let bad_numbers = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.0];
    let modes = [
        VideoAspectReframeMode::CoverCrop,
        VideoAspectReframeMode::BlurFill,
        VideoAspectReframeMode::ContainLetterbox,
    ];
    let defaults = [0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 1.0];

    // 1. 主映像クリップの非有限値・負のゼロは既定値へ、通常値は変更しない
    for field in 0..9 {
        for &bad in &bad_numbers {
            let mut t = ClipTransform::default();
            match field {
                0 => t.crop_x = bad,
                1 => t.crop_y = bad,
                2 => t.crop_width = bad,
                3 => t.crop_height = bad,
                4 => t.zoom = bad,
                5 => t.pan_x = bad,
                6 => t.pan_y = bad,
                7 => t.rotation_deg = bad,
                _ => t.opacity = bad,
            }
            let source = master(1920, 1080, vec![clip("c1", t)], Vec::new());
            for mode in modes {
                let out = build_reframed_sequence_for_variant(
                    &source,
                    &variant("a", "b", 1080, 1920, mode, true),
                );
                for c in primary_clips(&out) {
                    let got = transform_fields(&c.transform);
                    assert_clean(&format!("主映像 field={field} bad={bad:?} {mode:?}"), &got);
                    assert_eq!(got, defaults, "field={field} bad={bad:?} {mode:?}");
                }
                if let Some(bg) = out.tracks.iter().find(|t| t.id == BLUR_FILL_TRACK_ID) {
                    for c in &bg.clips {
                        assert_clean("背景", &transform_fields(&c.transform));
                        assert!((1.04..=10.0).contains(&c.transform.zoom));
                        assert!((-5.0..=5.0).contains(&c.adjustment.exposure));
                    }
                }
            }
        }
    }
    let normal = ClipTransform {
        zoom: 1.25,
        pan_x: 0.1,
        pan_y: -0.2,
        rotation_deg: 7.0,
        opacity: 0.8,
        crop_x: 0.1,
        crop_y: 0.1,
        crop_width: 0.8,
        crop_height: 0.8,
    };
    let source = master(1920, 1080, vec![clip("c1", normal.clone())], Vec::new());
    for mode in modes {
        let out = build_reframed_sequence_for_variant(
            &source,
            &variant("a", "b", 1080, 1920, mode, true),
        );
        assert_eq!(
            primary_clips(&out)[0].transform,
            normal,
            "通常値は変更されない {mode:?}"
        );
    }
    let mut hot = clip(
        "c1",
        ClipTransform {
            zoom: 1.0e9,
            ..ClipTransform::default()
        },
    );
    hot.adjustment.exposure = 1.0e9;
    let hot_out = build_reframed_sequence_for_variant(
        &master(1920, 1080, vec![hot], Vec::new()),
        &variant("a", "b", 1080, 1920, VideoAspectReframeMode::BlurFill, true),
    );
    let bg = hot_out
        .tracks
        .iter()
        .find(|t| t.id == BLUR_FILL_TRACK_ID)
        .expect("背景");
    assert_eq!(bg.clips[0].transform.zoom, 10.0);
    assert_eq!(bg.clips[0].adjustment.exposure, 5.0);

    // 2. 字幕の位置・縁取り・文字間隔・サイズ
    let bad_style_numbers = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        -0.0,
        1.0e9,
        -1.0e9,
    ];
    let targets = [(1080, 1920), (1920, 1080), (1080, 1080)];
    for &bad in &bad_style_numbers {
        for position in [
            SubtitlePosition::Bottom,
            SubtitlePosition::Top,
            SubtitlePosition::Center,
        ] {
            for font_size in [0u32, 56, u32::MAX] {
                let style = SubtitleStyle {
                    font_size,
                    outline_width: bad,
                    letter_spacing: bad,
                    offset_x: bad,
                    offset_y: bad,
                    position,
                    ..SubtitleStyle::default()
                };
                let src = master(
                    1920,
                    1080,
                    vec![clip("c1", ClipTransform::default())],
                    vec![subtitle(
                        "s1",
                        "長い日本語の字幕テキストを縦長へ変換する",
                        style,
                    )],
                );
                for (w, h) in targets {
                    let out = build_reframed_sequence_for_variant(
                        &src,
                        &variant("a", "b", w, h, VideoAspectReframeMode::BlurFill, true),
                    );
                    let s = &out
                        .tracks
                        .iter()
                        .find(|t| t.kind == TrackKind::Subtitle)
                        .expect("字幕")
                        .subtitle_cues[0]
                        .style;
                    let label = format!("字幕 bad={bad:?} {position:?} font={font_size} {w}x{h}");
                    assert_clean(
                        &label,
                        &[s.outline_width, s.letter_spacing, s.offset_x, s.offset_y],
                    );
                    assert!((8..=240).contains(&s.font_size), "{label}");
                    assert!((0.0..=24.0).contains(&s.outline_width), "{label}");
                    assert!(
                        (MIN_SUBTITLE_LETTER_SPACING..=MAX_SUBTITLE_LETTER_SPACING)
                            .contains(&s.letter_spacing),
                        "{label}"
                    );
                    assert!((-0.30..=0.30).contains(&s.offset_x), "{label}");
                    assert!((-1.0..=1.0).contains(&s.offset_y), "{label}");
                }
            }
        }
    }

    // 2b. subtitle_safe_reflow == false でも非有限/-0.0 は正規化し font_size と本文は不変
    let raw_style = SubtitleStyle {
        font_size: 56,
        outline_width: f64::NAN,
        letter_spacing: f64::INFINITY,
        offset_x: -0.0,
        offset_y: f64::NEG_INFINITY,
        ..SubtitleStyle::default()
    };
    let clamped_style = SubtitleStyle {
        font_size: 56,
        outline_width: 99.0,
        letter_spacing: 999.0,
        offset_x: 5.0,
        offset_y: -5.0,
        ..SubtitleStyle::default()
    };
    let mut no_reflow_src = master(
        1920,
        1080,
        vec![clip("c1", ClipTransform::default())],
        vec![
            subtitle("s_keep", "元の本文を維持する", raw_style),
            subtitle("s_clamp", "範囲外だけ収める", clamped_style),
        ],
    );
    let mut hidden_sub = no_reflow_src.tracks[2].clone();
    hidden_sub.id = "sub_hidden".to_string();
    hidden_sub.visible = false;
    hidden_sub.subtitle_cues = vec![subtitle(
        "s_hidden",
        "非表示",
        SubtitleStyle {
            font_size: 72,
            outline_width: 99.0,
            ..SubtitleStyle::default()
        },
    )];
    no_reflow_src.tracks.push(hidden_sub);
    let no_reflow_out = build_reframed_sequence_for_variant(
        &no_reflow_src,
        &variant(
            "a",
            "b",
            1080,
            1920,
            VideoAspectReframeMode::BlurFill,
            false,
        ),
    );
    let sub_cues = &no_reflow_out
        .tracks
        .iter()
        .find(|t| t.id == "sub_1")
        .expect("字幕")
        .subtitle_cues;
    let kept_cue = &sub_cues[0];
    assert_eq!(kept_cue.style.font_size, 56);
    assert_eq!(kept_cue.text, "元の本文を維持する");
    assert_clean(
        "reflow=false スタイル衛生",
        &[
            kept_cue.style.outline_width,
            kept_cue.style.letter_spacing,
            kept_cue.style.offset_x,
            kept_cue.style.offset_y,
        ],
    );
    assert_eq!(sub_cues[1].style.outline_width, 24.0);
    assert_eq!(
        sub_cues[1].style.letter_spacing,
        MAX_SUBTITLE_LETTER_SPACING
    );
    assert_eq!(sub_cues[1].style.offset_x, 1.0);
    assert_eq!(sub_cues[1].style.offset_y, -1.0);
    let hidden_out = no_reflow_out
        .tracks
        .iter()
        .find(|t| t.id == "sub_hidden")
        .expect("非表示字幕");
    assert_eq!(hidden_out.subtitle_cues[0].style.outline_width, 99.0);

    // 2c. 横長→縦長・下寄せの offset_y 順序（±1 -> -0.05 -> -0.35..0.0）
    for (input_y, expected_y) in [(f64::NAN, -0.05_f64), (0.5, 0.0), (-0.9, -0.35)] {
        let ys = SubtitleStyle {
            position: SubtitlePosition::Bottom,
            offset_y: input_y,
            ..SubtitleStyle::default()
        };
        let o = build_reframed_sequence_for_variant(
            &master(
                1920,
                1080,
                vec![clip("c1", ClipTransform::default())],
                vec![subtitle("sy", "字幕", ys)],
            ),
            &variant("a", "b", 1080, 1920, VideoAspectReframeMode::BlurFill, true),
        );
        let got_y = o
            .tracks
            .iter()
            .find(|t| t.kind == TrackKind::Subtitle)
            .expect("字幕")
            .subtitle_cues[0]
            .style
            .offset_y;
        assert_eq!(
            got_y.to_bits(),
            expected_y.to_bits(),
            "offset_y={input_y:?}"
        );
    }

    // 3. 字幕文章の改行・不正文字
    let messy = "A\r\nB\rC\u{2028}D\u{2029}E\u{0085}F\u{FEFF}G\u{0007}H\tI";
    let src = master(
        1920,
        1080,
        vec![clip("c1", ClipTransform::default())],
        vec![
            subtitle("messy", messy, SubtitleStyle::default()),
            subtitle("empty", "", SubtitleStyle::default()),
        ],
    );
    let out = build_reframed_sequence_for_variant(
        &src,
        &variant("a", "b", 1080, 1920, VideoAspectReframeMode::BlurFill, true),
    );
    let cues = &out
        .tracks
        .iter()
        .find(|t| t.kind == TrackKind::Subtitle)
        .expect("字幕")
        .subtitle_cues;
    assert_eq!(cues[0].text, "A\nB\nC\nD\nE\nFGH I");
    assert_eq!(cues[1].text, "");

    // 4. 再変換の冪等性（背景ぼかしが二重にならない）
    let mut ramp_src = master(
        1920,
        1080,
        vec![clip("c1", ClipTransform::default())],
        vec![subtitle(
            "s1",
            "横長マスタから縦長ショート動画へ",
            SubtitleStyle::default(),
        )],
    );
    ramp_src.speed_ramps.push(SpeedRampSpec::new(
        "c1",
        vec![SpeedRampSegment::new(0, 2000, 1.5)],
    ));
    ramp_src
        .clip_source_fps
        .insert("c1".to_string(), RationalFps { num: 30, den: 1 });
    ramp_src.clip_image_sequences.insert(
        "c1".to_string(),
        ImageSequenceClipSpec {
            prefix: "cel_".to_string(),
            pad_width: 4,
            start_number: 1,
            end_number: 1,
            frames: BTreeMap::from([(1, "/tmp/cel_0001.png".to_string())]),
            missing_indices: Vec::new(),
            gap_policy: GapPolicy::HoldPrevious,
            substitute_path: None,
        },
    );
    let blur_9_16 = variant("a", "b", 1080, 1920, VideoAspectReframeMode::BlurFill, true);
    let blur_1_1 = variant("a", "b", 1080, 1080, VideoAspectReframeMode::BlurFill, true);
    let once = build_reframed_sequence_for_variant(&ramp_src, &blur_9_16);
    let twice = build_reframed_sequence_for_variant(&once, &blur_1_1);
    let backdrops: Vec<_> = twice
        .tracks
        .iter()
        .filter(|t| t.id == BLUR_FILL_TRACK_ID)
        .collect();
    assert_eq!(backdrops.len(), 1, "背景ぼかしトラックは 1 本のまま");
    assert_eq!(twice.tracks[0].id, BLUR_FILL_TRACK_ID);
    assert_eq!(backdrops[0].clips.len(), 1);
    assert_eq!(
        backdrops[0].clips[0].id,
        format!("{BLUR_FILL_TRACK_ID}_v1_c1")
    );
    assert_eq!(primary_clips(&twice).len(), 1);
    assert_eq!(
        twice.speed_ramps.len(),
        once.speed_ramps.len(),
        "倍速の対応表が重複しない"
    );
    assert_eq!(twice.clip_source_fps.len(), once.clip_source_fps.len());
    assert_eq!(
        twice.clip_image_sequences.len(),
        once.clip_image_sequences.len(),
        "連番画像の対応表が重複しない"
    );
    let flat_ids: Vec<&str> = twice
        .speed_ramps
        .iter()
        .map(|r| r.clip_id.as_str())
        .collect();
    assert!(
        flat_ids
            .iter()
            .all(|id| !id.contains("__reframe_blur_bg_v1___reframe")),
        "{flat_ids:?}"
    );
    // 同じ入力からの 2 回の変換は完全に一致する
    let twice_again = build_reframed_sequence_for_variant(&once, &blur_1_1);
    assert_eq!(
        serde_json::to_string(&twice).expect("JSON"),
        serde_json::to_string(&twice_again).expect("JSON")
    );
    let once_again = build_reframed_sequence_for_variant(&ramp_src, &blur_9_16);
    assert_eq!(once, once_again);

    // 5. 同じ ID のクリップが複数でも背景クリップ ID は重複しない／元は不変
    let dup_src = master(
        1920,
        1080,
        vec![
            clip("dup", ClipTransform::default()),
            clip("dup", ClipTransform::default()),
            clip("dup", ClipTransform::default()),
        ],
        Vec::new(),
    );
    let dup_json_before = serde_json::to_string(&dup_src).expect("JSON");
    let dup_out = build_reframed_sequence_for_variant(&dup_src, &blur_9_16);
    let bg = dup_out
        .tracks
        .iter()
        .find(|t| t.id == BLUR_FILL_TRACK_ID)
        .expect("背景");
    let bg_ids: Vec<&str> = bg.clips.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(
        bg_ids,
        vec![
            format!("{BLUR_FILL_TRACK_ID}_v1_dup"),
            format!("{BLUR_FILL_TRACK_ID}_v1_dup_2"),
            format!("{BLUR_FILL_TRACK_ID}_v1_dup_3"),
        ],
        "背景クリップ ID の重複回避規則が一致しません"
    );
    assert_eq!(
        dup_json_before,
        serde_json::to_string(&dup_src).expect("JSON")
    );

    let dup_collision_src = master(
        1920,
        1080,
        vec![
            clip("dup", ClipTransform::default()),
            clip("dup_2", ClipTransform::default()),
            clip("dup", ClipTransform::default()),
        ],
        Vec::new(),
    );
    let dup_collision_out = build_reframed_sequence_for_variant(&dup_collision_src, &blur_9_16);
    let bg_col = dup_collision_out
        .tracks
        .iter()
        .find(|t| t.id == BLUR_FILL_TRACK_ID)
        .expect("背景");
    let mut col_ids: Vec<&str> = bg_col.clips.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(col_ids.len(), 3);
    col_ids.sort_unstable();
    col_ids.dedup();
    assert_eq!(col_ids.len(), 3, "既存 _2 ID と衝突しました");

    // 6. 空映像トラック・source_path 空・duration 0・3D クリップは背景を作らず正常終了
    let empty_src = master(1920, 1080, Vec::new(), Vec::new());
    let empty_out = build_reframed_sequence_for_variant(&empty_src, &blur_9_16);
    assert!(empty_out.tracks.iter().all(|t| t.id != BLUR_FILL_TRACK_ID));
    let mut zero_dur = clip("z", ClipTransform::default());
    zero_dur.duration_ms = 0;
    let mut empty_path = clip("ep", ClipTransform::default());
    empty_path.source_path = "   ".to_string();
    let mut model3d = clip("m3", ClipTransform::default());
    model3d.source_path = "/tmp/asset.glb".to_string();
    let skip_src = master(1920, 1080, vec![zero_dur, empty_path, model3d], Vec::new());
    let skip_out = build_reframed_sequence_for_variant(&skip_src, &blur_9_16);
    assert!(skip_out.tracks.iter().all(|t| t.id != BLUR_FILL_TRACK_ID));
}

// ---------------------------------------------------------------------------
// シナリオ 7：通常の縦横比変換は変更前と同じ結果
// ---------------------------------------------------------------------------

fn reframe_baseline_json() -> String {
    let source = master(
        1920,
        1080,
        vec![clip(
            "clip_main",
            ClipTransform {
                zoom: 1.25,
                ..ClipTransform::default()
            },
        )],
        vec![subtitle(
            "sub_main",
            "横長マスタから縦長ショート動画へ自動リフレーム書き出し",
            SubtitleStyle {
                font_size: 54,
                outline_width: 3.5,
                letter_spacing: 1.2,
                offset_x: 0.12,
                offset_y: -0.04,
                position: SubtitlePosition::Bottom,
                ..SubtitleStyle::default()
            },
        )],
    );
    let variants = [
        variant(
            "shorts_9_16",
            "ショート 9:16",
            1080,
            1920,
            VideoAspectReframeMode::BlurFill,
            true,
        ),
        variant(
            "square_1_1",
            "正方形 1:1",
            1080,
            1080,
            VideoAspectReframeMode::CoverCrop,
            true,
        ),
        variant(
            "contain_9_16",
            "余白維持 9:16",
            1080,
            1920,
            VideoAspectReframeMode::ContainLetterbox,
            false,
        ),
    ];
    variants
        .iter()
        .map(|v| {
            serde_json::to_string(&build_reframed_sequence_for_variant(&source, v)).expect("JSON")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn fnv1a(text: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for b in text.bytes() {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// 変更前の `origin/main` で採取した通常変換結果（JSON 文字列。四則演算と整数のみなので厳密一致）。
const REFRAME_BASELINE_FNV: u64 = 0xdd97_6481_75fb_f261;

#[test]
fn scenario_7_normal_reframe_matches_origin_main_baseline() {
    let json = reframe_baseline_json();
    let hash = fnv1a(&json);
    assert_eq!(
        hash, REFRAME_BASELINE_FNV,
        "通常の縦横比変換結果が変わりました（採取値 {hash:#018x}）"
    );
}
