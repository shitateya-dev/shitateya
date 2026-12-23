use shitateya_core::features::timeline::adapters::parse_loudnorm_json;

fn loudnorm_stderr(
    input_i: &str,
    input_tp: &str,
    input_lra: &str,
    input_thresh: &str,
    target_offset: &str,
) -> String {
    format!(
        "[Parsed_loudnorm_0 @ 0x0] {{\n\
         \t\"input_i\" : \"{input_i}\",\n\
         \t\"input_tp\" : \"{input_tp}\",\n\
         \t\"input_lra\" : \"{input_lra}\",\n\
         \t\"input_thresh\" : \"{input_thresh}\",\n\
         \t\"output_i\" : \"-14.00\",\n\
         \t\"output_tp\" : \"-1.50\",\n\
         \t\"output_lra\" : \"5.00\",\n\
         \t\"output_thresh\" : \"-24.00\",\n\
         \t\"normalization_type\" : \"dynamic\",\n\
         \t\"target_offset\" : \"{target_offset}\"\n\
         }}\n"
    )
}

#[test]
fn export_loudnorm_rejects_partial_nonfinite_for_audible_audio_while_preserving_silence_skip() {
    let normal = parse_loudnorm_json(&loudnorm_stderr(
        "-14.20", "-1.50", "6.40", "-24.50", "0.20",
    ));
    let inf_offset =
        parse_loudnorm_json(&loudnorm_stderr("-14.20", "-1.50", "6.40", "-24.50", "inf"));
    let silence = parse_loudnorm_json(&loudnorm_stderr("-inf", "-inf", "0.00", "-inf", "inf"));
    let below_gate =
        parse_loudnorm_json(&loudnorm_stderr("-70.01", "-inf", "0.00", "-inf", "0.00"));
    let audible_boundary_neg_inf_tp =
        parse_loudnorm_json(&loudnorm_stderr("-70.00", "-inf", "0.00", "-inf", "0.00"));
    let audible_neg_inf_tp =
        parse_loudnorm_json(&loudnorm_stderr("-14.00", "-inf", "6.40", "-24.50", "0.00"));
    let audible_neg_inf_lra = parse_loudnorm_json(&loudnorm_stderr(
        "-14.00", "-1.50", "-inf", "-24.50", "0.00",
    ));
    let audible_neg_inf_thresh =
        parse_loudnorm_json(&loudnorm_stderr("-14.00", "-1.50", "6.40", "-inf", "0.00"));
    let nan_tp = parse_loudnorm_json(&loudnorm_stderr("-inf", "NaN", "0.00", "-inf", "0.00"));
    let pos_inf_tp = parse_loudnorm_json(&loudnorm_stderr("-inf", "inf", "0.00", "-inf", "0.00"));

    println!(
        "LOUDNORM_PARSE normal={normal:?} inf_offset={inf_offset:?} silence_silent={:?} below_gate_silent={:?} boundary_70={audible_boundary_neg_inf_tp:?} neg_inf_tp={audible_neg_inf_tp:?} neg_inf_lra={audible_neg_inf_lra:?} neg_inf_thresh={audible_neg_inf_thresh:?} nan_tp={nan_tp:?} pos_inf_tp={pos_inf_tp:?}",
        silence.map(|m| m.is_effectively_silent()),
        below_gate.map(|m| m.is_effectively_silent()),
    );

    // 1. 正常系
    let n = normal.expect("all-finite loudnorm measurement must parse");
    assert_eq!(n.integrated_lufs, -14.2);
    assert_eq!(n.true_peak_dbtp, -1.5);
    assert_eq!(n.loudness_range_lu, 6.4);
    assert_eq!(n.threshold_lufs, -24.5);
    assert_eq!(n.target_offset_lu, 0.2);
    assert!(!n.is_effectively_silent());

    // 2. target_offset のみ非有限な場合の既存互換（0.0 フォールバック）
    let o = inf_offset.expect("non-finite target_offset must fall back to 0.0");
    assert_eq!(o.target_offset_lu, 0.0);
    assert!(!o.is_effectively_silent());

    // 3. 完全無音・絶対ゲート未満（-70.01 LUFS）の既存互換（無音スキップ）
    let s = silence.expect("silence loudnorm output must remain parseable for skipping");
    assert!(s.is_effectively_silent());
    let b = below_gate.expect("below-gate loudnorm output must remain parseable for skipping");
    assert!(b.is_effectively_silent());

    // 4. 可聴域（-70.00 境界を含む）で一部項目だけ -inf の場合は拒否
    assert!(
        audible_boundary_neg_inf_tp.is_none(),
        "audible boundary (-70.00 LUFS) with -inf true peak must be rejected, got {audible_boundary_neg_inf_tp:?}"
    );
    assert!(
        audible_neg_inf_tp.is_none(),
        "audible measurement with -inf true peak must be rejected, got {audible_neg_inf_tp:?}"
    );
    assert!(
        audible_neg_inf_lra.is_none(),
        "audible measurement with -inf loudness range must be rejected, got {audible_neg_inf_lra:?}"
    );
    assert!(
        audible_neg_inf_thresh.is_none(),
        "audible measurement with -inf threshold must be rejected, got {audible_neg_inf_thresh:?}"
    );

    // 5. NaN / +inf の既存防御
    assert!(nan_tp.is_none(), "NaN true peak must be rejected");
    assert!(pos_inf_tp.is_none(), "+inf true peak must be rejected");
}
