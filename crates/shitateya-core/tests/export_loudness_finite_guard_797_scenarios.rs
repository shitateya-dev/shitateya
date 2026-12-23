use shitateya_core::features::timeline::adapters::parse_ebur128_summary;
use shitateya_core::features::timeline::domain::{
    AppliedLoudness, LoudnessMeasurement, LoudnessTarget, OutputLoudness,
};

fn sample_target() -> LoudnessTarget {
    LoudnessTarget {
        integrated_lufs: -14.0,
        true_peak_dbtp: -1.0,
        loudness_range_lu: 11.0,
    }
}

fn sample_before() -> LoudnessMeasurement {
    LoudnessMeasurement {
        integrated_lufs: -18.0,
        true_peak_dbtp: -2.0,
        loudness_range_lu: 6.0,
        threshold_lufs: -28.0,
        target_offset_lu: 0.0,
    }
}

#[test]
fn export_loudness_rejects_nonfinite_summary_and_reports_unmeasured_instead_of_peak_priority() {
    let valid_summary = "Summary:\n  Integrated loudness:\n    I:         -14.2 LUFS\n  True peak:\n    Peak:       -1.2 dBFS\n";
    let nan_summary = "Summary:\n  Integrated loudness:\n    I:           NaN LUFS\n  True peak:\n    Peak:       -1.2 dBFS\n";
    let inf_summary = "Summary:\n  Integrated loudness:\n    I:           inf LUFS\n  True peak:\n    Peak:       -1.2 dBFS\n";
    let neg_inf_peak = "Summary:\n  Integrated loudness:\n    I:         -14.2 LUFS\n  True peak:\n    Peak:       -inf dBFS\n";

    let p_valid = parse_ebur128_summary(valid_summary);
    let p_nan = parse_ebur128_summary(nan_summary);
    let p_inf = parse_ebur128_summary(inf_summary);
    let p_neg_inf = parse_ebur128_summary(neg_inf_peak);
    println!("PARSE valid={p_valid:?} nan={p_nan:?} inf={p_inf:?} neg_inf_peak={p_neg_inf:?}");

    let target = sample_target();
    let before = sample_before();

    let res_nan = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: f64::NAN,
            true_peak_dbtp: -1.2,
        }),
    );
    let res_inf_peak = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: -14.2,
            true_peak_dbtp: f64::INFINITY,
        }),
    );
    let res_neg_inf = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: f64::NEG_INFINITY,
            true_peak_dbtp: f64::NEG_INFINITY,
        }),
    );
    println!(
        "NORM nan=({:?},{:?}) inf_peak=({:?},{:?}) neg_inf=({:?},{:?})",
        res_nan.target_reached,
        res_nan.note,
        res_inf_peak.target_reached,
        res_inf_peak.note,
        res_neg_inf.target_reached,
        res_neg_inf.note,
    );

    let res_reached = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: -14.2,
            true_peak_dbtp: -1.2,
        }),
    );
    let res_missed = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: -16.5,
            true_peak_dbtp: -1.0,
        }),
    );

    assert_eq!(
        p_valid,
        Some(OutputLoudness {
            integrated_lufs: -14.2,
            true_peak_dbtp: -1.2,
        })
    );
    assert_eq!(p_nan, None);
    assert_eq!(p_inf, None);
    assert_eq!(p_neg_inf, None);

    for bad in [&res_nan, &res_inf_peak, &res_neg_inf] {
        assert_eq!(bad.measured_output, None);
        assert_eq!(bad.target_reached, None);
        assert!(bad
            .note
            .as_deref()
            .is_some_and(|n| n.starts_with("書き出したファイルの音の大きさを測れませんでした:")));
    }

    assert_eq!(res_reached.target_reached, Some(true));
    assert_eq!(res_reached.note, None);
    assert_eq!(res_missed.target_reached, Some(false));
    assert!(res_missed
        .note
        .as_deref()
        .is_some_and(|n| n.starts_with("真のピークを優先したため")));
}
