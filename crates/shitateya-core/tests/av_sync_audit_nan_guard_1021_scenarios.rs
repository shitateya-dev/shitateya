//! 利用者シナリオ: 映像・音声同期ずれ検査における異常計測時刻の誤合格防止
//! （フェイルクローズ、Issue #1021）。

use shitateya_core::features::timeline::domain::{
    audit_av_sync_cues, AvSyncCueSample, RationalFps,
};

fn cue(
    label: &str,
    nominal_time_sec: f64,
    video_flash_sec: f64,
    audio_beep_sec: f64,
) -> AvSyncCueSample {
    AvSyncCueSample {
        label: label.to_string(),
        nominal_time_sec,
        video_flash_sec,
        audio_beep_sec,
    }
}

#[test]
fn scenario_1_non_finite_nominal_times_never_report_drift_free() {
    let fps = RationalFps::FPS_23_976;
    let cases = [
        (
            "nan_mid",
            vec![
                cue("冒頭", 0.0, 0.0, 0.0),
                cue("中間", f64::NAN, 10.0, 10.0),
                cue("終盤", 20.0, 20.0, 20.0),
            ],
        ),
        (
            "pos_inf_mid",
            vec![
                cue("冒頭", 0.0, 0.0, 0.0),
                cue("中間", f64::INFINITY, 10.0, 10.0),
                cue("終盤", 20.0, 20.0, 20.0),
            ],
        ),
        (
            "neg_inf_mid",
            vec![
                cue("冒頭", 0.0, 0.0, 0.0),
                cue("中間", f64::NEG_INFINITY, 10.0, 10.0),
                cue("終盤", 20.0, 20.0, 20.0),
            ],
        ),
        ("single_nan_time", vec![cue("単点", f64::NAN, 0.0, 0.0)]),
        (
            "single_inf_time",
            vec![cue("単点", f64::INFINITY, 0.0, 0.0)],
        ),
    ];

    for (label, samples) in cases {
        let report = audit_av_sync_cues(fps, &samples);
        println!(
            "SCENARIO1 case={label} slope={} all_within_1f={} drift_free={}",
            report.drift_slope_ms_per_sec, report.all_within_one_frame, report.drift_free
        );
        assert!(
            report.drift_slope_ms_per_sec.is_nan(),
            "非有限時刻 ({label}) で傾きがゼロ等へ丸められました: {}",
            report.drift_slope_ms_per_sec
        );
        assert!(
            !report.drift_free,
            "非有限時刻 ({label}) で drift_free=true と誤判定されました"
        );
    }
}

#[test]
fn scenario_2_valid_drift_free_and_drifting_reports_are_unchanged() {
    let fps = RationalFps::FPS_23_976;
    let steady = vec![
        cue("冒頭", 0.0, 0.0, 0.0),
        cue("中間", 30.0, 30.0, 30.0),
        cue("終盤", 60.0, 60.0, 60.0),
    ];
    let drifting = vec![
        cue("冒頭", 0.0, 0.0, 0.0),
        cue("中間", 10.0, 10.010, 10.0),
        cue("終盤", 20.0, 20.020, 20.0),
    ];

    let r_steady = audit_av_sync_cues(fps, &steady);
    let r_drifting = audit_av_sync_cues(fps, &drifting);

    println!(
        "SCENARIO2 steady=(slope={:.6},end_diff={:.6},drift_free={}) drifting=(slope={:.6},end_diff={:.6},drift_free={})",
        r_steady.drift_slope_ms_per_sec,
        r_steady.end_minus_start_ms,
        r_steady.drift_free,
        r_drifting.drift_slope_ms_per_sec,
        r_drifting.end_minus_start_ms,
        r_drifting.drift_free,
    );

    assert!((r_steady.drift_slope_ms_per_sec - 0.0).abs() < 1e-9);
    assert!((r_steady.end_minus_start_ms - 0.0).abs() < 1e-9);
    assert!(r_steady.drift_free);

    assert!((r_drifting.drift_slope_ms_per_sec - 1.0).abs() < 1e-6);
    assert!((r_drifting.end_minus_start_ms - 20.0).abs() < 1e-6);
    assert!(!r_drifting.drift_free);
}
