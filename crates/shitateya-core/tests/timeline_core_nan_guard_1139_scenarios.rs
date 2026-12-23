//! 利用者シナリオ: タイムライン中核計算の非有限値保護（Issue #1139）。
//!
//! 色合成 7 モード、画面フィット枠サイズ、補間曲線 6 種（ベジェ制御点含む）、
//! クリップ／トラック音量合算、クリップ再生速度算出に `NaN` / `±Infinity` /
//! 加算オーバーフローが混入しても安全な中立値・有限範囲へ退避し、通常の有限値では
//! 変更前とビット単位で完全一致することを検証する。

use shitateya_core::features::timeline::domain::{
    fit_target_box, ClipColorAdjustment, ClipFitMode, ClipTransform, EasingKind, EffectKind,
    EffectSpec, TimelineBlendMode, TimelineClip, TimelineSequence, TimelineTrack,
};

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
}

fn sample_clip(volume_db: f64, audio_gain_db: f64, speed: Option<f64>) -> TimelineClip {
    let effects = speed
        .map(|intensity| {
            vec![EffectSpec {
                id: "spd".to_string(),
                kind: EffectKind::Speed,
                enabled: true,
                intensity,
                color_hex: None,
                secondary: None,
            }]
        })
        .unwrap_or_default();
    TimelineClip {
        id: "c1".to_string(),
        name: "clip".to_string(),
        source_path: "dummy.mp4".to_string(),
        start_ms: 0,
        duration_ms: 1_000,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects,
        volume_db,
        audio_gain_db,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn sample_track(volume_db: f64, gain_db: f64) -> TimelineTrack {
    let seq = TimelineSequence::default_studio_layout("proj-1139".to_string(), 1920, 1080, 30);
    let mut track = seq.tracks.into_iter().find(|t| t.id == "a_bgm").unwrap();
    track.volume_db = volume_db;
    track.gain_db = gain_db;
    track
}

#[test]
fn scenario_1_blend_channel_guards_non_finite_inputs() {
    let modes = [
        TimelineBlendMode::Normal,
        TimelineBlendMode::Multiply,
        TimelineBlendMode::Screen,
        TimelineBlendMode::Add,
        TimelineBlendMode::Overlay,
        TimelineBlendMode::Darken,
        TimelineBlendMode::Lighten,
    ];
    let values = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.5];

    let mut checked = 0usize;
    let mut failed = 0usize;
    for mode in modes {
        for base in values {
            for top in values {
                if base.is_finite() && top.is_finite() {
                    continue;
                }
                checked += 1;
                let got = mode.blend_channel(base, top);
                let sb = if base.is_finite() {
                    base.clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let st = if top.is_finite() {
                    top.clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let expected = mode.blend_channel(sb, st);
                if !got.is_finite() || !(0.0..=1.0).contains(&got) || (got - expected).abs() > 1e-12
                {
                    failed += 1;
                    eprintln!("BLEND_FAIL mode={mode:?} base={base} top={top} got={got} expected={expected}");
                }
            }
        }
    }

    eprintln!("ISSUE_1139_METRICS blend_guard: {failed}/{checked}");
    assert_eq!(
        failed, 0,
        "blend_channel non-finite guard failures detected"
    );
}

#[test]
fn scenario_2_fit_target_box_guards_non_finite_zoom_and_rotation() {
    let cases = [
        (ClipFitMode::Contain, f64::NAN, 0.0, (1920.0, 1080.0)),
        (ClipFitMode::Contain, f64::INFINITY, 0.0, (1920.0, 1080.0)),
        (
            ClipFitMode::Contain,
            f64::NEG_INFINITY,
            0.0,
            (1920.0, 1080.0),
        ),
        (ClipFitMode::Cover, f64::INFINITY, 0.0, (1920.0, 1080.0)),
        (ClipFitMode::Cover, 1.0, f64::NAN, (1920.0, 1080.0)),
        (ClipFitMode::Cover, 1.0, f64::INFINITY, (1920.0, 1080.0)),
        (ClipFitMode::Cover, 1.0, f64::NEG_INFINITY, (1920.0, 1080.0)),
    ];

    let mut failed = 0usize;
    for (mode, zoom, rot, (ew, eh)) in cases {
        let (gw, gh) = fit_target_box(mode, 1920, 1080, zoom, rot);
        if !gw.is_finite() || !gh.is_finite() || (gw - ew).abs() > 1e-9 || (gh - eh).abs() > 1e-9 {
            failed += 1;
            eprintln!("FIT_FAIL mode={mode:?} zoom={zoom} rot={rot} got=({gw},{gh})");
        }
    }

    eprintln!("ISSUE_1139_METRICS fit_box_guard: {failed}/{}", cases.len());
    assert_eq!(
        failed, 0,
        "fit_target_box non-finite guard failures detected"
    );
}

#[test]
fn scenario_3_easing_apply_guards_non_finite_progress_and_bezier_handles() {
    let easings = [
        EasingKind::Linear,
        EasingKind::EaseIn,
        EasingKind::EaseOut,
        EasingKind::EaseInOut,
        EasingKind::Hold,
        EasingKind::CubicBezier {
            x1: 0.25,
            y1: 0.1,
            x2: 0.25,
            y2: 1.0,
        },
    ];

    let mut checked = 0usize;
    let mut failed = 0usize;
    for easing in easings {
        for u in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            checked += 1;
            let got = easing.apply(u);
            if !got.is_finite() {
                failed += 1;
                eprintln!("EASE_FAIL easing={easing:?} u={u} got={got}");
            }
            if u.is_nan() && got != 0.0 {
                failed += 1;
                eprintln!("EASE_NAN_NOT_ZERO easing={easing:?} got={got}");
            }
        }
    }

    let bad_beziers = [
        EasingKind::CubicBezier {
            x1: f64::NAN,
            y1: 0.2,
            x2: 0.8,
            y2: 0.9,
        },
        EasingKind::CubicBezier {
            x1: 0.2,
            y1: f64::NAN,
            x2: 0.8,
            y2: 0.9,
        },
        EasingKind::CubicBezier {
            x1: 0.2,
            y1: 0.2,
            x2: f64::NAN,
            y2: 0.9,
        },
        EasingKind::CubicBezier {
            x1: 0.2,
            y1: 0.2,
            x2: 0.8,
            y2: f64::NAN,
        },
        EasingKind::CubicBezier {
            x1: f64::INFINITY,
            y1: f64::NEG_INFINITY,
            x2: f64::NEG_INFINITY,
            y2: f64::INFINITY,
        },
    ];
    for bz in bad_beziers {
        checked += 1;
        let got = bz.apply(0.5);
        if !got.is_finite() {
            failed += 1;
            eprintln!("BEZIER_FAIL bz={bz:?} got={got}");
        }
    }

    eprintln!("ISSUE_1139_METRICS easing_guard: {failed}/{checked}");
    assert_eq!(
        failed, 0,
        "EasingKind::apply non-finite guard failures detected"
    );
}

#[test]
fn scenario_4_gain_and_speed_guards_match_export_plan() {
    let gain_cases = [
        (f64::NAN, 3.0, 3.0),
        (3.0, f64::NAN, 3.0),
        (f64::INFINITY, 2.0, 2.0),
        (2.0, f64::NEG_INFINITY, 2.0),
        (f64::INFINITY, f64::NEG_INFINITY, 0.0),
        (f64::MAX, f64::MAX, 0.0),
        (f64::MIN, f64::MIN, 0.0),
    ];

    let mut checked = 0usize;
    let mut failed = 0usize;
    for (v, g, expected) in gain_cases {
        checked += 2;
        let clip_got = sample_clip(v, g, None).effective_audio_gain_db();
        let track_got = sample_track(v, g).effective_gain_db();
        if !clip_got.is_finite() || (clip_got - expected).abs() > 1e-12 {
            failed += 1;
            eprintln!("CLIP_GAIN_FAIL v={v} g={g} got={clip_got} expected={expected}");
        }
        if !track_got.is_finite() || (track_got - expected).abs() > 1e-12 {
            failed += 1;
            eprintln!("TRACK_GAIN_FAIL v={v} g={g} got={track_got} expected={expected}");
        }
    }

    for spd in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        checked += 1;
        let got = sample_clip(0.0, 0.0, Some(spd)).effective_speed();
        if !got.is_finite() || (got - 1.0).abs() > 1e-12 {
            failed += 1;
            eprintln!("SPEED_FAIL spd={spd} got={got} expected=1.0");
        }
    }

    eprintln!("ISSUE_1139_METRICS gain_speed_guard: {failed}/{checked}");
    assert_eq!(failed, 0, "gain/speed non-finite guard failures detected");
}

#[test]
fn scenario_5_normal_finite_core_baseline_is_bit_identical() {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;

    for mode in [
        TimelineBlendMode::Normal,
        TimelineBlendMode::Multiply,
        TimelineBlendMode::Screen,
        TimelineBlendMode::Add,
        TimelineBlendMode::Overlay,
        TimelineBlendMode::Darken,
        TimelineBlendMode::Lighten,
    ] {
        fnv1a_update(
            &mut hash,
            &mode.blend_channel(0.32, 0.74).to_bits().to_le_bytes(),
        );
    }
    let (w1, h1) = fit_target_box(ClipFitMode::Cover, 1920, 1080, 1.35, 22.5);
    fnv1a_update(&mut hash, &w1.to_bits().to_le_bytes());
    fnv1a_update(&mut hash, &h1.to_bits().to_le_bytes());
    for easing in [
        EasingKind::Linear,
        EasingKind::EaseIn,
        EasingKind::EaseOut,
        EasingKind::EaseInOut,
        EasingKind::Hold,
        EasingKind::CubicBezier {
            x1: 0.42,
            y1: 0.0,
            x2: 0.58,
            y2: 1.0,
        },
    ] {
        fnv1a_update(&mut hash, &easing.apply(0.37).to_bits().to_le_bytes());
    }
    fnv1a_update(
        &mut hash,
        &sample_clip(-3.5, 2.0, Some(1.75))
            .effective_audio_gain_db()
            .to_bits()
            .to_le_bytes(),
    );
    fnv1a_update(
        &mut hash,
        &sample_clip(0.0, 0.0, Some(1.75))
            .effective_speed()
            .to_bits()
            .to_le_bytes(),
    );
    fnv1a_update(
        &mut hash,
        &sample_track(-2.25, 1.5)
            .effective_gain_db()
            .to_bits()
            .to_le_bytes(),
    );

    let _seq = TimelineSequence::default_studio_layout("proj-1139".to_string(), 1920, 1080, 30);
    eprintln!("ISSUE_1139_BASELINE_HASH=0x{hash:016x}");
    // 変更前（origin/main）の同一入力に対する全6計算のハッシュと完全一致を確認
    assert_eq!(
        hash, 0x4375_62a3_7fa7_c212,
        "通常の有限値による中核計算結果が変更前と一致していません"
    );
}
