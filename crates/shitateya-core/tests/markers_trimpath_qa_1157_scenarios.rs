//! 利用者シナリオ: タイムラインマーカー管理とトリムパス演出の
//! 境界値・数値安全・仕様整合 QA（Issue #1157）。
//!
//! 正本: `docs/system/scenarios/markers-trimpath-qa-1157.md`

use std::f64::consts::{PI, TAU};

use shitateya_core::features::timeline::domain::{
    estimate_beats_from_mono_pcm, evaluate_trim_path_at_frame_rational, parse_trim_path_hex_rgba,
    trim_paths_active_frame_span_rational, BeatDetectionOptions, DetectedBeats, EasingKind,
    RationalFps, TimelineMarker, TimelineMarkerKind, TrimPathAnchor, TrimPathLineCap,
    TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec, TrimPathOverlay,
    DEFAULT_BEAT_COLOR_HEX, DEFAULT_DOWNBEAT_COLOR_HEX,
};

const SAMPLE_RATE: u32 = 22_050;

/// 指定 BPM で主拍クリックと任意のオフビート（8分裏拍）強打を持つモノラル PCM を生成する。
fn synthesize_percussive_track(
    bpm: f64,
    duration_sec: f64,
    sample_rate: u32,
    offbeat_amp: f64,
    scale: f64,
) -> Vec<f32> {
    let total_samples = (duration_sec * f64::from(sample_rate)).round() as usize;
    let mut samples = vec![0.0_f32; total_samples];
    let beat_sec = 60.0 / bpm;

    let add_hit = |buf: &mut [f32], start_sec: f64, amp: f64, base_hz: f64| {
        let start_idx = (start_sec * f64::from(sample_rate)).round() as usize;
        let len = (0.09 * f64::from(sample_rate)) as usize;
        let mut phase = 0.0_f64;
        for offset in 0..len {
            let idx = start_idx + offset;
            if idx >= buf.len() {
                break;
            }
            let t = offset as f64 / f64::from(sample_rate);
            let freq = base_hz + base_hz * 1.8 * (-t * 36.0).exp();
            phase += TAU * freq / f64::from(sample_rate);
            let env = (-t * 26.0).exp();
            let click = (-t * 220.0).exp() * (TAU * 1_650.0 * t).sin() * 0.30;
            buf[idx] += (scale * amp * (phase.sin() * env + click)) as f32;
        }
    };

    let mut beat_idx = 0usize;
    loop {
        let start_sec = 0.10 + beat_idx as f64 * beat_sec;
        if start_sec >= duration_sec - 0.05 {
            break;
        }
        let is_downbeat = beat_idx.is_multiple_of(4);
        let main_amp = if is_downbeat { 0.95 } else { 0.68 };
        let main_hz = if is_downbeat { 58.0 } else { 95.0 };
        add_hit(&mut samples, start_sec, main_amp, main_hz);

        if offbeat_amp > 0.0 {
            let off_sec = start_sec + beat_sec * 0.5;
            if off_sec < duration_sec - 0.05 {
                add_hit(&mut samples, off_sec, offbeat_amp, 210.0);
            }
        }
        beat_idx += 1;
    }

    samples
}

fn assert_detected_beats_invariants(res: &DetectedBeats, label: &str) {
    assert!(
        res.estimated_bpm.is_finite()
            && res.estimated_bpm >= 0.0
            && !res.estimated_bpm.is_sign_negative(),
        "{label}: estimated_bpm must be finite non-negative (+0.0), got {:?}",
        res.estimated_bpm
    );
    assert_eq!(
        res.beat_times_ms.len(),
        res.beat_positions_in_bar.len(),
        "{label}: beat_times_ms and beat_positions_in_bar length mismatch"
    );
    assert_eq!(
        res.beat_times_ms.len(),
        res.bar_numbers.len(),
        "{label}: beat_times_ms and bar_numbers length mismatch"
    );
    for (idx, &t) in res.beat_times_ms.iter().enumerate() {
        assert!(
            t <= res.analyzed_duration_ms,
            "{label}: beat[{idx}]={t} exceeds analyzed_duration_ms={}",
            res.analyzed_duration_ms
        );
        if idx > 0 {
            assert!(
                t >= res.beat_times_ms[idx - 1],
                "{label}: beat_times_ms must be non-decreasing ({} -> {t})",
                res.beat_times_ms[idx - 1]
            );
        }
    }

    let mut expected_downbeats = Vec::new();
    let mut prev_bar = 0_u32;
    let mut prev_downbeat_bar = 0_u32;
    for (idx, (&pos, &bar)) in res
        .beat_positions_in_bar
        .iter()
        .zip(res.bar_numbers.iter())
        .enumerate()
    {
        assert!(
            (1..=4).contains(&pos),
            "{label}: beat_positions_in_bar[{idx}]={pos} out of 1..=4"
        );
        assert!(
            bar >= prev_bar,
            "{label}: bar_numbers must be non-decreasing ({prev_bar} -> {bar})"
        );
        prev_bar = bar;
        if pos == 1 {
            assert!(
                bar >= 1 && bar > prev_downbeat_bar,
                "{label}: downbeat bar number must be >= 1 and strictly increasing (prev={prev_downbeat_bar}, got={bar})"
            );
            prev_downbeat_bar = bar;
            expected_downbeats.push(res.beat_times_ms[idx]);
        }
    }
    assert_eq!(
        res.downbeat_times_ms, expected_downbeats,
        "{label}: downbeat_times_ms must match beats with beat_positions_in_bar == 1"
    );
}

fn make_overlay() -> TrimPathOverlay {
    TrimPathOverlay {
        id: "tp_qa_1157".to_string(),
        name: "QA トリムパス".to_string(),
        enabled: true,
        start_ms: 0,
        duration_ms: 2_000,
        draw_duration_ms: Some(1_000),
        trim_start_pct: 0.0,
        trim_end_pct: 1.0,
        easing: EasingKind::Linear,
        anchors: vec![
            TrimPathAnchor::corner(0.1, 0.5),
            TrimPathAnchor::corner(0.9, 0.5),
        ],
        closed: false,
        stroke_color_hex: "#38bdf8".to_string(),
        stroke_width_px: 8.0,
        line_cap: TrimPathLineCap::Round,
        line_join: TrimPathLineJoin::Round,
        opacity: 1.0,
        dashed: false,
        dash_length_px: 18.0,
        dash_gap_px: 12.0,
        marker: TrimPathMarkerSpec {
            kind: TrimPathMarkerKind::Arrow,
            size_px: 24.0,
            color_hex: "#f97316".to_string(),
            border_color_hex: Some("#ffffff".to_string()),
            image_path: None,
            orient_to_path: true,
            rotation_offset_deg: 0.0,
            visible_at_start: true,
        },
    }
}

fn assert_non_negative_finite(val: f64, label: &str) {
    assert!(
        val.is_finite() && val >= 0.0 && !val.is_sign_negative(),
        "{label} must be finite non-negative (+0.0), got {val:?} (sign_neg={})",
        val.is_sign_negative()
    );
}

#[test]
fn s1_marker_validation_whitespace_control_chars_pickup_and_compat() {
    // 1. 前後空白（全角含む）・制御文字・行区切りを含む id の拒否
    for bad_id in [
        " m1 ",
        "m1 ",
        " m1",
        "\u{3000}m1",
        "m1\u{3000}",
        "m1\n",
        "m\n1",
        "m1\r\n",
        "m1\t",
        "m1\0",
        "m1\u{2028}",
    ] {
        let m = TimelineMarker::new(bad_id, 500, "通常", "#38bdf8", TimelineMarkerKind::Manual);
        assert!(
            m.validate().is_err(),
            "marker id={bad_id:?} must be rejected"
        );
    }

    // 2. 制御文字・行区切りを含む label の拒否と正当な記号ラベルの受理
    for bad_label in [
        "Intro\nDrop",
        "Intro\r",
        "Intro\t",
        "Intro\0",
        "Intro\x7f",
        "Intro\u{2028}",
        "Intro\u{2029}",
    ] {
        let m = TimelineMarker::new("m1", 500, bad_label, "#38bdf8", TimelineMarkerKind::Manual);
        assert!(
            m.validate().is_err(),
            "marker label={bad_label:?} must be rejected"
        );
    }
    for ok_label in ["-12dB", "+1サビ", "A=B", "小節1 (1拍目)"] {
        let m = TimelineMarker::new("m1", 500, ok_label, "#38bdf8", TimelineMarkerKind::Manual);
        assert!(
            m.validate().is_ok(),
            "marker label={ok_label:?} must be accepted"
        );
    }

    // 3. 制御文字・行区切りを含む色文字列の拒否と半角スペース互換維持
    for bad_hex in [
        "#38bdf8\n",
        "\t#38bdf8",
        "#38bdf8\r\n",
        "#38bdf8\0",
        "#38bdf8\u{2028}",
    ] {
        let m = TimelineMarker::new("m1", 500, "ok", bad_hex, TimelineMarkerKind::Manual);
        assert!(
            m.validate().is_err(),
            "TimelineMarker color_hex={bad_hex:?} must be rejected"
        );
        let opts = BeatDetectionOptions {
            marker_color_hex: bad_hex.to_string(),
            ..BeatDetectionOptions::default()
        };
        assert!(
            opts.validate().is_err(),
            "BeatDetectionOptions marker_color_hex={bad_hex:?} must be rejected"
        );
    }
    for ok_hex in ["#38bdf8", "#f59e0b", " #38bdf8 "] {
        let m = TimelineMarker::new("m1", 500, "ok", ok_hex, TimelineMarkerKind::Manual);
        assert!(
            m.validate().is_ok(),
            "TimelineMarker color_hex={ok_hex:?} must be accepted"
        );
        let opts = BeatDetectionOptions {
            marker_color_hex: ok_hex.to_string(),
            ..BeatDetectionOptions::default()
        };
        assert!(
            opts.validate().is_ok(),
            "BeatDetectionOptions marker_color_hex={ok_hex:?} must be accepted"
        );
    }

    // 4. 弱起 (bar_number=0) と小節頭 (beat_in_bar=1) 矛盾の拒否と正当な拍子表現受理
    let mut bad_pickup = TimelineMarker::new_beat("b_bad", 200, 0, 1, DEFAULT_BEAT_COLOR_HEX);
    bad_pickup.label = "弱起矛盾".to_string();
    assert!(
        bad_pickup.validate().is_err(),
        "bar_number=0 with beat_in_bar=1 must be rejected"
    );

    for pickup_beat in [2_u8, 3, 4] {
        let pickup =
            TimelineMarker::new_beat("b_pick", 200, 0, pickup_beat, DEFAULT_BEAT_COLOR_HEX);
        assert!(pickup.validate().is_ok());
        assert_eq!(pickup.label, format!("弱起・{pickup_beat}拍目"));
        assert!(!pickup.is_downbeat());
    }

    let downbeat = TimelineMarker::new_beat("b_down", 500, 1, 1, DEFAULT_BEAT_COLOR_HEX);
    assert!(downbeat.validate().is_ok());
    assert_eq!(downbeat.label, "小節1 (1拍目)");
    assert_eq!(downbeat.color_hex, DEFAULT_DOWNBEAT_COLOR_HEX);
    assert!(downbeat.is_downbeat());

    let regular = TimelineMarker::new_beat("b_reg", 1_000, 1, 2, DEFAULT_BEAT_COLOR_HEX);
    assert!(regular.validate().is_ok());
    assert_eq!(regular.label, "小節1・2拍目");
    assert!(!regular.is_downbeat());

    let five_four = TimelineMarker::new_beat("b_54", 2_000, 2, 5, DEFAULT_BEAT_COLOR_HEX);
    assert!(
        five_four.validate().is_ok(),
        "5/4 / 6/8 beat_in_bar=5 must remain valid"
    );

    // 5. 旧 JSON 後方互換（beat_in_bar / bar_number 省略）
    let legacy_json = r##"{"id":"legacy_1","time_ms":1200,"label":"旧マーカー","color_hex":"#38bdf8","kind":"beat"}"##;
    let legacy: TimelineMarker = serde_json::from_str(legacy_json).expect("deserialize legacy");
    assert_eq!(legacy.beat_in_bar, None);
    assert_eq!(legacy.bar_number, None);
    assert!(legacy.validate().is_ok());
}

#[test]
fn s2_beat_detection_min_interval_extremes_and_determinism() {
    // 1. min_beat_interval_ms 制約の厳密保証（裏打強調混入・空振り禁止）
    let track_120 = synthesize_percussive_track(120.0, 8.0, SAMPLE_RATE, 0.0, 1.0);
    let track_120_offbeat = synthesize_percussive_track(120.0, 8.0, SAMPLE_RATE, 0.85, 1.0);
    let track_180_offbeat = synthesize_percussive_track(180.0, 8.0, SAMPLE_RATE, 0.85, 1.0);

    for (label, pcm, min_interval_ms) in [
        ("120bpm_min600", &track_120, 600_u32),
        ("120bpm_min500", &track_120, 500_u32),
        ("120bpm_offbeat_min400", &track_120_offbeat, 400_u32),
        ("180bpm_offbeat_min250", &track_180_offbeat, 250_u32),
    ] {
        let opts = BeatDetectionOptions {
            min_beat_interval_ms: min_interval_ms,
            ..BeatDetectionOptions::default()
        };
        let res = estimate_beats_from_mono_pcm(label, pcm, SAMPLE_RATE, &opts)
            .unwrap_or_else(|e| panic!("{label}: {e:?}"));
        assert_detected_beats_invariants(&res, label);
        assert!(
            res.beat_times_ms.len() >= 4,
            "{label}: expected >= 4 beats (must not vacuously pass empty), got {}",
            res.beat_times_ms.len()
        );
        for pair in res.beat_times_ms.windows(2) {
            let gap = pair[1] - pair[0];
            assert!(
                gap >= min_interval_ms,
                "{label}: adjacent beat gap {gap}ms < min_beat_interval_ms={min_interval_ms}ms (beats={:?})",
                res.beat_times_ms
            );
        }
    }

    // 極端 min_beat_interval_ms (上限 BPM < 60) は安全な空結果
    for too_large_interval in [1_001_u32, 2_000] {
        let opts = BeatDetectionOptions {
            min_beat_interval_ms: too_large_interval,
            ..BeatDetectionOptions::default()
        };
        let res = estimate_beats_from_mono_pcm("too_slow", &track_120, SAMPLE_RATE, &opts)
            .expect("empty safe result");
        assert_detected_beats_invariants(&res, "too_slow");
        assert_eq!(res.estimated_bpm, 0.0);
        assert!(res.beat_times_ms.is_empty());
    }

    // 境界正当値（validate 通過）
    for opts in [
        BeatDetectionOptions {
            min_beat_interval_ms: 1_000,
            sensitivity: 0.5,
            ..BeatDetectionOptions::default()
        },
        BeatDetectionOptions {
            min_beat_interval_ms: 80,
            sensitivity: 10.0,
            ..BeatDetectionOptions::default()
        },
    ] {
        assert!(opts.validate().is_ok());
    }

    // 既定 120 BPM 非退行＋決定性
    let default_opts = BeatDetectionOptions::default();
    let run1 = estimate_beats_from_mono_pcm("det_120", &track_120, SAMPLE_RATE, &default_opts)
        .expect("run 1");
    let run2 = estimate_beats_from_mono_pcm("det_120", &track_120, SAMPLE_RATE, &default_opts)
        .expect("run 2");
    assert_detected_beats_invariants(&run1, "det_120");
    assert!(
        (run1.estimated_bpm - 120.0).abs() <= 2.0,
        "expected ~120 BPM, got {}",
        run1.estimated_bpm
    );
    assert!(run1.beat_times_ms.len() >= 12 && !run1.downbeat_times_ms.is_empty());
    assert_eq!(run1, run2);

    // 2. 極端振幅・極端サンプルレート・非有限バッファ
    let mut spike_120 = track_120.clone();
    spike_120[1_000] = f32::MAX;
    let tiny_120 = synthesize_percussive_track(120.0, 4.0, SAMPLE_RATE, 0.0, 1e-3);
    let neg_zero_buf = vec![-0.0_f32; SAMPLE_RATE as usize * 2];
    let all_nonfinite = vec![f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::NAN];
    let sr_192k = synthesize_percussive_track(120.0, 4.0, 192_000, 0.0, 0.9);

    for (label, samples, sr) in [
        ("f32_max_spike", spike_120.as_slice(), SAMPLE_RATE),
        ("tiny_1e_3", tiny_120.as_slice(), SAMPLE_RATE),
        ("neg_zero_buf", neg_zero_buf.as_slice(), SAMPLE_RATE),
        ("all_nonfinite", all_nonfinite.as_slice(), SAMPLE_RATE),
        ("sr_1", &track_120[..200], 1_u32),
        ("sr_4", &track_120[..200], 4_u32),
        ("sr_10", &track_120[..200], 10_u32),
        ("sr_192k", sr_192k.as_slice(), 192_000_u32),
        ("sr_u32_max", &track_120[..200], u32::MAX),
    ] {
        let res = estimate_beats_from_mono_pcm(label, samples, sr, &default_opts)
            .unwrap_or_else(|e| panic!("{label}: {e:?}"));
        assert_detected_beats_invariants(&res, label);
    }
    let nf_res = estimate_beats_from_mono_pcm("nf", &all_nonfinite, SAMPLE_RATE, &default_opts)
        .expect("all nonfinite");
    assert_eq!(nf_res.estimated_bpm, 0.0);
    assert!(nf_res.beat_times_ms.is_empty());
}

#[test]
fn s3_trim_path_validation_control_chars_overflow_and_nonfinite_dash() {
    // 1. parse_trim_path_hex_rgba: 制御文字・行区切り拒否、半角スペース許容、UTF-8 安全
    for bad_hex in [
        "#38bdf8\n",
        "\t#38bdf8",
        "#38bdf8\r\n",
        "#38bdf8\0",
        "#38bdf880\n",
        "#38bdf8\x0b",
        "#38bdf8\x0c",
        "#38bdf8\u{2028}",
        "#38bdf8\u{2029}",
        "#ああ",
        "#１２",
    ] {
        assert_eq!(
            parse_trim_path_hex_rgba(bad_hex),
            None,
            "hex={bad_hex:?} must be rejected"
        );
    }
    assert_eq!(
        parse_trim_path_hex_rgba(" #38BDF8 "),
        Some([0x38, 0xbd, 0xf8, 0xff])
    );
    assert_eq!(
        parse_trim_path_hex_rgba("#38bdf880"),
        Some([0x38, 0xbd, 0xf8, 0x80])
    );

    // 2. id 前後空白（全角含む）・制御文字・行区切り
    for bad_id in [
        " tp1 ",
        "tp1 ",
        " tp1",
        "\u{3000}tp1",
        "tp1\u{3000}",
        "tp1\n",
        "tp\n1",
        "tp1\0",
        "tp1\t",
        "tp1\u{2028}",
    ] {
        let mut ov = make_overlay();
        ov.id = bad_id.to_string();
        assert!(ov.validate().is_err(), "id={bad_id:?} must be rejected");
    }

    // 3. name 制御文字・行区切り
    for bad_name in ["ルート\n線", "ルート\0", "ルート\r", "ルート\u{2029}"] {
        let mut ov = make_overlay();
        ov.name = bad_name.to_string();
        assert!(ov.validate().is_err(), "name={bad_name:?} must be rejected");
    }

    // 4. 時刻区間 u32 桁あふれ拒否と境界正当値受理
    for (start_ms, duration_ms) in [(u32::MAX, 1_000_u32), (u32::MAX - 500, 501)] {
        let mut ov = make_overlay();
        ov.start_ms = start_ms;
        ov.duration_ms = duration_ms;
        ov.draw_duration_ms = None;
        assert!(
            ov.validate().is_err(),
            "overflow start={start_ms}, dur={duration_ms} must be rejected"
        );
    }
    let mut ov_max_ok = make_overlay();
    ov_max_ok.start_ms = u32::MAX - 1_000;
    ov_max_ok.duration_ms = 1_000;
    ov_max_ok.draw_duration_ms = Some(500);
    assert!(ov_max_ok.validate().is_ok());

    // 5. dashed == false でも非有限 dash 値を拒否（有限値は互換受理）
    for bad_dash in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut ov = make_overlay();
        ov.dashed = false;
        ov.dash_length_px = bad_dash;
        assert!(ov.validate().is_err());

        let mut ov2 = make_overlay();
        ov2.dashed = false;
        ov2.dash_gap_px = bad_dash;
        assert!(ov2.validate().is_err());
    }
    let mut ov_dash_off_zero = make_overlay();
    ov_dash_off_zero.dashed = false;
    ov_dash_off_zero.dash_length_px = 0.0;
    ov_dash_off_zero.dash_gap_px = 0.0;
    assert!(ov_dash_off_zero.validate().is_ok());

    let mut ov_dash_on_bad = make_overlay();
    ov_dash_on_bad.dashed = true;
    ov_dash_on_bad.dash_length_px = 0.1;
    assert!(ov_dash_on_bad.validate().is_err());

    // 6. marker.image_path 制御文字（kind == Image / Arrow 両方）
    for kind in [TrimPathMarkerKind::Image, TrimPathMarkerKind::Arrow] {
        for bad_path in ["a\nb.png", "a\0b.png", "a\rb.png", "a\u{2028}b.png"] {
            let mut ov = make_overlay();
            ov.marker.kind = kind;
            ov.marker.image_path = Some(bad_path.to_string());
            assert!(
                ov.validate().is_err(),
                "kind={kind:?}, image_path={bad_path:?} must be rejected"
            );
        }
    }

    // 7. marker.border_color_hex / stroke_color_hex / marker.color_hex 制御文字・行区切り
    for bad_border in [
        "\n",
        "\t",
        "\r\n",
        "\x0c",
        "#ffffff\n",
        "\t#ffffff",
        "#ffffff\0",
        "#ffffff\u{2028}",
    ] {
        let mut ov = make_overlay();
        ov.marker.border_color_hex = Some(bad_border.to_string());
        assert!(
            ov.validate().is_err(),
            "border_color_hex={bad_border:?} must be rejected"
        );
    }
    for bad_col in ["#38bdf8\n", "\t#38bdf8", "#38bdf8\0", "#38bdf8\u{2028}"] {
        let mut ov_s = make_overlay();
        ov_s.stroke_color_hex = bad_col.to_string();
        assert!(ov_s.validate().is_err());
        let mut ov_m = make_overlay();
        ov_m.marker.color_hex = bad_col.to_string();
        assert!(ov_m.validate().is_err());
    }

    // 8. marker.rotation_offset_deg 非有限値
    for bad_deg in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut ov = make_overlay();
        ov.marker.rotation_offset_deg = bad_deg;
        assert!(ov.validate().is_err());
    }
}

#[test]
fn s4_trim_path_eval_signed_zero_extreme_angles_span_and_compat() {
    let fps = RationalFps::FPS_30;

    // 1. trim_paths_active_frame_span_rational の非有限アンカー一貫除外
    let mut bad_nan = make_overlay();
    bad_nan.anchors[0].x = f64::NAN;
    let mut bad_handle = make_overlay();
    bad_handle.anchors[0].handle_out_y = Some(f64::NEG_INFINITY);

    assert_eq!(
        trim_paths_active_frame_span_rational(&[bad_nan.clone(), bad_handle.clone()], fps),
        None
    );
    assert!(evaluate_trim_path_at_frame_rational(&bad_nan, 0, fps, 1920, 1080).is_none());
    assert!(evaluate_trim_path_at_frame_rational(&bad_handle, 0, fps, 1920, 1080).is_none());

    let mut good_later = make_overlay();
    good_later.id = "good_later".to_string();
    good_later.start_ms = 1_000;
    good_later.duration_ms = 1_000;
    let expected_span = (
        good_later.start_frame_index_rational(fps),
        good_later.end_frame_index_rational(fps),
    );
    assert_eq!(
        trim_paths_active_frame_span_rational(&[bad_nan, good_later, bad_handle], fps),
        Some(expected_span)
    );

    // 2. -0.0 符号正規化（3 ケース）
    // (a) orient_to_path = false かつ rotation_offset_deg = -0.0
    let mut nz_a = make_overlay();
    nz_a.marker.orient_to_path = false;
    nz_a.marker.rotation_offset_deg = -0.0;
    let eval_a = evaluate_trim_path_at_frame_rational(&nz_a, 0, fps, 1920, 1080).expect("eval a");
    assert_non_negative_finite(eval_a.marker_angle_rad, "nz_a.marker_angle_rad");

    // (b) orient_to_path = true かつ dy = -0.0 の水平パス + rotation_offset_deg = -0.0
    let mut nz_b = make_overlay();
    nz_b.anchors = vec![
        TrimPathAnchor::corner(0.2, 0.0),
        TrimPathAnchor::corner(0.8, -0.0),
    ];
    nz_b.marker.orient_to_path = true;
    nz_b.marker.rotation_offset_deg = -0.0;
    let eval_b = evaluate_trim_path_at_frame_rational(&nz_b, 15, fps, 1920, 1080).expect("eval b");
    assert_non_negative_finite(eval_b.tip_angle_rad, "nz_b.tip_angle_rad");
    assert_non_negative_finite(eval_b.marker_angle_rad, "nz_b.marker_angle_rad");

    // (c) trim_start_pct = -0.0, trim_end_pct = 1.0 および両端 -0.0
    for trim_end in [1.0_f64, -0.0] {
        let mut nz_c = make_overlay();
        nz_c.trim_start_pct = -0.0;
        nz_c.trim_end_pct = trim_end;
        nz_c.marker.rotation_offset_deg = -0.0;
        nz_c.anchors = vec![
            TrimPathAnchor::corner(0.0, 0.0),
            TrimPathAnchor::corner(1.0, 0.0),
        ];
        let ev = evaluate_trim_path_at_frame_rational(&nz_c, 0, fps, 1920, 1080).expect("eval c");
        assert_non_negative_finite(ev.raw_progress, "nz_c.raw_progress");
        assert_non_negative_finite(ev.eased_progress, "nz_c.eased_progress");
        assert_non_negative_finite(ev.trim_start_frac, "nz_c.trim_start_frac");
        assert_non_negative_finite(ev.trim_end_frac, "nz_c.trim_end_frac");
        assert_non_negative_finite(ev.total_arc_length_px, "nz_c.total_arc_length_px");
        assert_non_negative_finite(ev.drawn_arc_length_px, "nz_c.drawn_arc_length_px");
        assert_non_negative_finite(ev.tip.x, "nz_c.tip.x");
        assert_non_negative_finite(ev.tip.y, "nz_c.tip.y");
        assert_non_negative_finite(ev.tip_angle_rad, "nz_c.tip_angle_rad");
        assert_non_negative_finite(ev.marker_angle_rad, "nz_c.marker_angle_rad");
    }

    // 3. 極端有限 rotation_offset_deg と通常範囲 (-360..=360) 互換
    for normal_deg in [-90.0_f64, 0.0, 90.0, 180.0, 360.0] {
        let mut ov = make_overlay();
        ov.marker.orient_to_path = false;
        ov.marker.rotation_offset_deg = normal_deg;
        let ev = evaluate_trim_path_at_frame_rational(&ov, 15, fps, 1920, 1080).expect("normal");
        assert!(
            (ev.marker_angle_rad - normal_deg.to_radians()).abs() < 1e-12,
            "normal_deg={normal_deg}: expected {}, got {}",
            normal_deg.to_radians(),
            ev.marker_angle_rad
        );
    }
    for extreme_deg in [1e300_f64, -1e300, f64::MAX, -f64::MAX, -720.0] {
        let mut ov_off = make_overlay();
        ov_off.marker.orient_to_path = false;
        ov_off.marker.rotation_offset_deg = extreme_deg;
        let ev_off =
            evaluate_trim_path_at_frame_rational(&ov_off, 15, fps, 1920, 1080).expect("ext off");
        assert!(
            ev_off.marker_angle_rad.is_finite()
                && (0.0..TAU).contains(&ev_off.marker_angle_rad)
                && (ev_off.marker_angle_rad as f32).is_finite(),
            "extreme_deg={extreme_deg} (orient=false): got {}",
            ev_off.marker_angle_rad
        );

        let mut ov_on = make_overlay();
        ov_on.marker.orient_to_path = true;
        ov_on.marker.rotation_offset_deg = extreme_deg;
        let ev_on =
            evaluate_trim_path_at_frame_rational(&ov_on, 15, fps, 1920, 1080).expect("ext on");
        assert!(
            ev_on.marker_angle_rad.is_finite()
                && ev_on.marker_angle_rad >= -PI
                && ev_on.marker_angle_rad < 3.0 * PI
                && (ev_on.marker_angle_rad as f32).is_finite(),
            "extreme_deg={extreme_deg} (orient=true): got {}",
            ev_on.marker_angle_rad
        );
        if extreme_deg == -720.0 {
            assert_non_negative_finite(ev_off.marker_angle_rad, "ext_off -720");
            assert_non_negative_finite(ev_on.marker_angle_rad, "ext_on -720");
        }
    }

    // 4. 未検証 start_ms = u32::MAX オーバーレイの飽和安全動作
    let mut ov_u32_max = make_overlay();
    ov_u32_max.start_ms = u32::MAX;
    ov_u32_max.duration_ms = 1_000;
    ov_u32_max.draw_duration_ms = Some(500);
    assert_eq!(ov_u32_max.end_ms(), u32::MAX);
    let sf = ov_u32_max.start_frame_index_rational(fps);
    let ef = ov_u32_max.end_frame_index_rational(fps);
    let cf = ov_u32_max.completion_frame_index_rational(fps);
    assert!(ef > sf);
    assert!(sf <= cf && cf < ef);
    let ev_sat = evaluate_trim_path_at_frame_rational(&ov_u32_max, sf, fps, 1920, 1080)
        .expect("saturated start_ms evaluates cleanly");
    assert_eq!(ev_sat.raw_progress, 1.0);
    assert!(ev_sat.is_complete);

    // 5. 極端座標・非退行・serde ラウンドトリップ
    let mut huge_mul = make_overlay();
    huge_mul.anchors = vec![
        TrimPathAnchor::corner(0.0, 0.0),
        TrimPathAnchor::corner(1e308, 0.0),
    ];
    assert!(evaluate_trim_path_at_frame_rational(&huge_mul, 15, fps, 1920, 1080).is_none());

    // 頂点座標・各単一セグメント長は有限のまま、累積加算のみが Inf になる境界（width = 1920）
    let mut huge_cum = make_overlay();
    huge_cum.anchors = vec![
        TrimPathAnchor::corner(0.0, 0.0),
        TrimPathAnchor::corner(4e304, 0.0),
        TrimPathAnchor::corner(-4e304, 0.0),
    ];
    let p1 = 4e304_f64 * 1920.0;
    let p2 = -4e304_f64 * 1920.0;
    let seg0 = (p1 - 0.0).hypot(0.0);
    let seg1 = (p2 - p1).hypot(0.0);
    assert!(p1.is_finite() && p2.is_finite());
    assert!(seg0.is_finite() && seg1.is_finite());
    assert!((seg0 + seg1).is_infinite());
    assert!(evaluate_trim_path_at_frame_rational(&huge_cum, 15, fps, 1920, 1080).is_none());

    let mut near_limit = make_overlay();
    near_limit.anchors = vec![
        TrimPathAnchor::corner(0.0, 0.0),
        TrimPathAnchor::corner(1e304, 0.0),
    ];
    let ev_lim = evaluate_trim_path_at_frame_rational(&near_limit, 15, fps, 1000, 1000)
        .expect("finite near-limit line evaluates without NaN");
    assert!(ev_lim.tip.x.is_finite() && ev_lim.tip.y.is_finite());
    assert!(ev_lim.tip_angle_rad.is_finite() && ev_lim.marker_angle_rad.is_finite());

    // 非退行: L 字・3 次ベジェ曲線・閉パス・trim_start == trim_end
    let mut curved_closed = make_overlay();
    curved_closed.closed = true;
    curved_closed.anchors = vec![
        TrimPathAnchor::curved(0.2, 0.2, Some((0.1, 0.4)), Some((0.4, 0.1))),
        TrimPathAnchor::corner(0.8, 0.2),
        TrimPathAnchor::corner(0.8, 0.8),
    ];
    assert!(curved_closed.validate().is_ok());
    let ev_cc =
        evaluate_trim_path_at_frame_rational(&curved_closed, 15, fps, 1280, 720).expect("curved");
    assert!(ev_cc.polyline.len() >= 2 && ev_cc.total_arc_length_px > 0.0);

    let mut same_trim = make_overlay();
    same_trim.trim_start_pct = 0.5;
    same_trim.trim_end_pct = 0.5;
    assert!(same_trim.validate().is_ok());
    let ev_st = evaluate_trim_path_at_frame_rational(&same_trim, 15, fps, 1280, 720).expect("same");
    assert_eq!(ev_st.drawn_arc_length_px, 0.0);
    assert!(ev_st.polyline.is_empty());

    // serde ラウンドトリップ + 省略可能フィールドなし旧 JSON 互換
    let serialized = serde_json::to_string(&curved_closed).expect("serialize");
    let roundtrip: TrimPathOverlay = serde_json::from_str(&serialized).expect("deserialize");
    assert_eq!(curved_closed, roundtrip);

    let legacy_tp_json = r#"{
        "id": "legacy_tp",
        "name": "旧パス",
        "start_ms": 0,
        "duration_ms": 1000,
        "anchors": [{"x": 0.1, "y": 0.2}, {"x": 0.9, "y": 0.8}]
    }"#;
    let legacy_tp: TrimPathOverlay = serde_json::from_str(legacy_tp_json).expect("legacy tp");
    assert!(legacy_tp.enabled);
    assert!(legacy_tp.validate().is_ok());
}
