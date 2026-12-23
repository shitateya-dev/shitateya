//! 利用者シナリオ検証（Issue #1050）:
//! 音声加工（`audio_dsp.rs`）および色調補正（`color_pipeline.rs`）ドメインの
//! 深層境界値・非数値（NaN/±Inf/-0.0）・オーバーフロー・検証/実処理/往復整合を検証する。

use std::collections::BTreeMap;
use std::f64::consts::PI;

use shitateya_core::features::timeline::domain::{
    apply_base_color_adjustment_rgba, apply_clip_color_pipeline_rgba, apply_color_curves_rgba,
    apply_film_look_rgba, apply_hsl_qualifier_rgba, apply_power_window_rgba,
    clamp_brickwall_stereo, constant_power_pan_gains, equal_power_fade_in, equal_power_fade_out,
    evaluate_pan_keyframes, evaluate_volume_keyframes_db, evaluate_volume_keyframes_gain,
    film_grain_frame_seed, pitch_shift_stereo_pcm, AudioCompressorSpec, AudioEchoSpec, AudioEqSpec,
    AudioNoiseReductionSpec, AudioPanKeyframe, AudioReverbSpec, AudioVolumeInterpolation,
    AudioVolumeKeyframe, ClipAdvancedColorSpec, ClipAudioDspProcessor, ClipAudioDspSpec,
    ClipColorAdjustment, ColorCurvePoint, ColorCurvesSpec, ColorNodeGraphSpec, ColorNodeKind,
    ColorNodeTopology, ColorPipelineNode, FilmGrainSize, FilmLookSpec, HslQualifierGrade,
    HslQualifierSpec, PowerWindowGrade, PowerWindowShape, PowerWindowSpec, SerialCustomGradeDelta,
    TimelineError, BRICKWALL_LIMITER_CEILING_DB, MAX_COMPRESSOR_ATTACK_MS,
    MAX_COMPRESSOR_MAKEUP_DB, MAX_COMPRESSOR_RATIO, MAX_COMPRESSOR_RELEASE_MS,
    MAX_COMPRESSOR_THRESHOLD_DB, MAX_ECHO_DELAY_MS, MAX_ECHO_FEEDBACK, MAX_ECHO_WET_MIX,
    MAX_EQ_BAND_GAIN_DB, MAX_EQ_LOW_CUT_HZ, MAX_NOISE_REDUCTION_FLOOR_DB, MAX_PAN_KEYFRAME_VALUE,
    MAX_PITCH_SEMITONES, MAX_REVERB_DAMPING, MAX_REVERB_DECAY_SEC, MAX_REVERB_PRE_DELAY_MS,
    MAX_REVERB_WET_MIX, MAX_VOLUME_KEYFRAME_DB, MIN_COMPRESSOR_ATTACK_MS, MIN_COMPRESSOR_MAKEUP_DB,
    MIN_COMPRESSOR_RATIO, MIN_COMPRESSOR_RELEASE_MS, MIN_COMPRESSOR_THRESHOLD_DB,
    MIN_ECHO_DELAY_MS, MIN_ECHO_FEEDBACK, MIN_ECHO_WET_MIX, MIN_EQ_BAND_GAIN_DB, MIN_EQ_LOW_CUT_HZ,
    MIN_NOISE_REDUCTION_FLOOR_DB, MIN_PAN_KEYFRAME_VALUE, MIN_PITCH_SEMITONES, MIN_REVERB_DAMPING,
    MIN_REVERB_DECAY_SEC, MIN_REVERB_PRE_DELAY_MS, MIN_REVERB_WET_MIX, MIN_VOLUME_KEYFRAME_DB,
};

fn rms_db(samples: &[f64]) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let mean_sq = samples.iter().map(|s| s * s).sum::<f64>() / samples.len() as f64;
    let rms = mean_sq.sqrt();
    if !rms.is_finite() || rms <= 1e-12 {
        if rms.is_infinite() {
            f64::INFINITY
        } else {
            -120.0
        }
    } else {
        20.0 * rms.log10()
    }
}

fn build_rich_test_rgba(width: usize, height: usize, tail: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(width * height * 4 + tail.len());
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
            let pixel = match idx % 6 {
                0 => [235, 35, 35, 255],   // red
                1 => [35, 215, 55, 255],   // green
                2 => [40, 95, 240, 255],   // blue
                3 => [245, 245, 240, 255], // highlight
                4 => [45, 48, 56, 255],    // shadow
                _ => [180, 120, 60, 0],    // transparent
            };
            buf.extend_from_slice(&pixel);
        }
    }
    buf.extend_from_slice(tail);
    buf
}

fn assert_alpha_and_tail_preserved(before: &[u8], after: &[u8], pixel_count: usize, label: &str) {
    assert_eq!(after.len(), before.len(), "{label}: buffer length changed");
    let valid_bytes = pixel_count * 4;
    assert_eq!(
        &after[valid_bytes..],
        &before[valid_bytes..],
        "{label}: tail bytes changed"
    );
    for i in 0..pixel_count {
        let o = i * 4;
        assert_eq!(
            after[o + 3],
            before[o + 3],
            "{label}: alpha changed at px {i}"
        );
        if before[o + 3] == 0 {
            assert_eq!(
                &after[o..o + 4],
                &before[o..o + 4],
                "{label}: transparent pixel changed at px {i}"
            );
        }
    }
}

#[test]
fn s1_1_echo_feedback_max_f32_boundary_and_json_roundtrip() {
    let max_fb = MAX_ECHO_FEEDBACK as f32;
    let max_spec = AudioEchoSpec {
        enabled: true,
        delay_ms: 250.0,
        feedback: max_fb,
        wet_mix: 0.3,
        ping_pong: false,
    };
    assert!(
        max_spec.validate().is_ok(),
        "documented MAX_ECHO_FEEDBACK ({max_fb}) must pass validate(), got {:?}",
        max_spec.validate()
    );

    let json =
        r#"{"enabled":true,"delay_ms":250.0,"feedback":0.85,"wet_mix":0.3,"ping_pong":false}"#;
    let parsed: AudioEchoSpec = serde_json::from_str(json).expect("echo JSON should deserialize");
    assert!(
        parsed.validate().is_ok(),
        "JSON echo feedback 0.85 must pass validate(), got {:?}",
        parsed.validate()
    );
    let roundtrip: AudioEchoSpec =
        serde_json::from_str(&serde_json::to_string(&parsed).expect("serialize"))
            .expect("roundtrip deserialize");
    assert_eq!(roundtrip, parsed);

    let one_ulp_over = f32::from_bits(max_fb.to_bits() + 1);
    for bad_fb in [
        one_ulp_over,
        0.850001_f32,
        1.0_f32,
        -0.001_f32,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
    ] {
        let bad = AudioEchoSpec {
            enabled: true,
            delay_ms: 250.0,
            feedback: bad_fb,
            wet_mix: 0.3,
            ping_pong: false,
        };
        assert!(
            matches!(bad.validate(), Err(TimelineError::InvalidSpec(_))),
            "feedback={bad_fb:?} must be rejected by validate()"
        );
    }
}

#[test]
fn s1_2_all_audio_dsp_specs_validation_boundaries_and_roundtrip() {
    let full_valid = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(0, MIN_VOLUME_KEYFRAME_DB),
            AudioVolumeKeyframe::smooth(500, -0.0),
            AudioVolumeKeyframe::linear(1_000, MAX_VOLUME_KEYFRAME_DB),
        ],
        eq: AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(MIN_EQ_LOW_CUT_HZ),
            low_gain_db: MIN_EQ_BAND_GAIN_DB,
            mid_gain_db: -0.0,
            high_gain_db: MAX_EQ_BAND_GAIN_DB,
        },
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: MIN_COMPRESSOR_THRESHOLD_DB,
            ratio: MAX_COMPRESSOR_RATIO,
            attack_ms: MIN_COMPRESSOR_ATTACK_MS,
            release_ms: MAX_COMPRESSOR_RELEASE_MS,
            makeup_gain_db: MAX_COMPRESSOR_MAKEUP_DB,
        },
        noise_reduction: AudioNoiseReductionSpec {
            enabled: true,
            strength: 1.0,
            floor_db: MIN_NOISE_REDUCTION_FLOOR_DB,
        },
        reverb: AudioReverbSpec {
            enabled: true,
            preset: "hall".to_string(),
            wet_mix: MAX_REVERB_WET_MIX as f32,
            decay_sec: MIN_REVERB_DECAY_SEC as f32,
            damping: MAX_REVERB_DAMPING as f32,
            pre_delay_ms: MAX_REVERB_PRE_DELAY_MS as f32,
        },
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: MIN_ECHO_DELAY_MS as f32,
            feedback: MAX_ECHO_FEEDBACK as f32,
            wet_mix: MAX_ECHO_WET_MIX as f32,
            ping_pong: true,
        },
        pan_keyframes: vec![
            AudioPanKeyframe::linear(0, MIN_PAN_KEYFRAME_VALUE as f32),
            AudioPanKeyframe::smooth(500, -0.0),
            AudioPanKeyframe {
                offset_ms: 1_000,
                pan: MAX_PAN_KEYFRAME_VALUE as f32,
                easing: "ease_in_out".to_string(),
            },
        ],
        pitch_semitones: MAX_PITCH_SEMITONES as f32,
        crossfade_in_ms: 500,
        crossfade_out_ms: 500,
    };
    assert!(full_valid.validate(1_000).is_ok());

    let serialized = serde_json::to_string(&full_valid).expect("serialize full dsp");
    let reloaded: ClipAudioDspSpec =
        serde_json::from_str(&serialized).expect("deserialize full dsp");
    assert_eq!(reloaded, full_valid);
    assert!(reloaded.validate(1_000).is_ok());

    // Lower / upper exact bounds check for EQ/compressor/NR/reverb/echo/pitch
    let full_alt_bounds = ClipAudioDspSpec {
        eq: AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(MAX_EQ_LOW_CUT_HZ),
            low_gain_db: MAX_EQ_BAND_GAIN_DB,
            mid_gain_db: MIN_EQ_BAND_GAIN_DB,
            high_gain_db: MIN_EQ_BAND_GAIN_DB,
        },
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: MAX_COMPRESSOR_THRESHOLD_DB,
            ratio: MIN_COMPRESSOR_RATIO,
            attack_ms: MAX_COMPRESSOR_ATTACK_MS,
            release_ms: MIN_COMPRESSOR_RELEASE_MS,
            makeup_gain_db: MIN_COMPRESSOR_MAKEUP_DB,
        },
        noise_reduction: AudioNoiseReductionSpec {
            enabled: true,
            strength: -0.0,
            floor_db: MAX_NOISE_REDUCTION_FLOOR_DB,
        },
        reverb: AudioReverbSpec {
            enabled: true,
            preset: "plate".to_string(),
            wet_mix: MIN_REVERB_WET_MIX as f32,
            decay_sec: MAX_REVERB_DECAY_SEC as f32,
            damping: MIN_REVERB_DAMPING as f32,
            pre_delay_ms: MIN_REVERB_PRE_DELAY_MS as f32,
        },
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: MAX_ECHO_DELAY_MS as f32,
            feedback: MIN_ECHO_FEEDBACK as f32,
            wet_mix: MIN_ECHO_WET_MIX as f32,
            ping_pong: false,
        },
        pitch_semitones: MIN_PITCH_SEMITONES as f32,
        crossfade_in_ms: 0,
        crossfade_out_ms: 0,
        ..ClipAudioDspSpec::default()
    };
    assert!(full_alt_bounds.validate(0).is_ok());

    // Invalid crossfade on duration_ms == 0
    let mut bad_xfade = ClipAudioDspSpec {
        crossfade_in_ms: 1,
        ..ClipAudioDspSpec::default()
    };
    assert!(bad_xfade.validate(0).is_err());
    bad_xfade.crossfade_in_ms = u32::MAX;
    bad_xfade.crossfade_out_ms = u32::MAX;
    assert!(bad_xfade.validate(u32::MAX).is_err());

    // Duplicate & unsorted timestamps
    let dup_vol = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(100, -3.0),
            AudioVolumeKeyframe::linear(100, 0.0),
        ],
        ..ClipAudioDspSpec::default()
    };
    assert!(dup_vol.validate(1_000).is_err());
    let unsorted_vol = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(200, -3.0),
            AudioVolumeKeyframe::linear(100, 0.0),
        ],
        ..ClipAudioDspSpec::default()
    };
    assert!(unsorted_vol.validate(1_000).is_err());
    let dup_pan = ClipAudioDspSpec {
        pan_keyframes: vec![
            AudioPanKeyframe::linear(100, -0.5),
            AudioPanKeyframe::linear(100, 0.5),
        ],
        ..ClipAudioDspSpec::default()
    };
    assert!(dup_pan.validate(1_000).is_err());
    let unsorted_pan = ClipAudioDspSpec {
        pan_keyframes: vec![
            AudioPanKeyframe::linear(200, -0.5),
            AudioPanKeyframe::linear(100, 0.5),
        ],
        ..ClipAudioDspSpec::default()
    };
    assert!(unsorted_pan.validate(1_000).is_err());

    // Invalid preset / easing
    assert!(AudioReverbSpec {
        preset: "HALL".to_string(),
        ..AudioReverbSpec::default()
    }
    .validate()
    .is_err());
    assert!(AudioPanKeyframe {
        offset_ms: 0,
        pan: 0.0,
        easing: "LINEAR".to_string(),
    }
    .validate()
    .is_err());

    // Echo delay_ms / wet_mix boundary rejections
    for bad_delay in [
        39.999_f32,
        1_500.001_f32,
        0.0,
        -10.0,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
    ] {
        assert!(
            AudioEchoSpec {
                delay_ms: bad_delay,
                ..AudioEchoSpec::default()
            }
            .validate()
            .is_err(),
            "delay_ms={bad_delay:?} must be rejected"
        );
    }
    for bad_wet in [
        -0.001_f32,
        1.001_f32,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
    ] {
        assert!(
            AudioEchoSpec {
                wet_mix: bad_wet,
                ..AudioEchoSpec::default()
            }
            .validate()
            .is_err(),
            "echo wet_mix={bad_wet:?} must be rejected"
        );
    }

    // pitch_semitones boundaries & -0.0 acceptance
    assert!(ClipAudioDspSpec {
        pitch_semitones: -0.0,
        ..ClipAudioDspSpec::default()
    }
    .validate(1_000)
    .is_ok());
    for bad_st in [
        -12.001_f32,
        12.001_f32,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
    ] {
        assert!(
            ClipAudioDspSpec {
                pitch_semitones: bad_st,
                ..ClipAudioDspSpec::default()
            }
            .validate(1_000)
            .is_err(),
            "pitch_semitones={bad_st:?} must be rejected"
        );
    }

    // Negative zero low_cut_hz rejected (< 20 Hz)
    assert!(AudioEqSpec {
        enabled: true,
        low_cut_hz: Some(-0.0),
        ..AudioEqSpec::default()
    }
    .validate()
    .is_err());

    // NaN / ±Inf rejections across volume / EQ / comp / NR / reverb / pan
    for bad_f64 in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(AudioVolumeKeyframe::linear(0, bad_f64).validate().is_err());
        assert!(AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(bad_f64),
            ..AudioEqSpec::default()
        }
        .validate()
        .is_err());
        assert!(AudioEqSpec {
            enabled: true,
            low_gain_db: bad_f64,
            ..AudioEqSpec::default()
        }
        .validate()
        .is_err());
        assert!(AudioCompressorSpec {
            enabled: true,
            threshold_db: bad_f64,
            ..AudioCompressorSpec::default()
        }
        .validate()
        .is_err());
        assert!(AudioCompressorSpec {
            enabled: true,
            ratio: bad_f64,
            ..AudioCompressorSpec::default()
        }
        .validate()
        .is_err());
        assert!(AudioNoiseReductionSpec {
            enabled: true,
            strength: bad_f64,
            ..AudioNoiseReductionSpec::default()
        }
        .validate()
        .is_err());
        assert!(AudioReverbSpec {
            enabled: true,
            decay_sec: bad_f64 as f32,
            ..AudioReverbSpec::default()
        }
        .validate()
        .is_err());
        assert!(AudioPanKeyframe::linear(0, bad_f64 as f32)
            .validate()
            .is_err());
    }
}

#[test]
fn s1_3_is_active_matches_non_finite_runtime_and_avoids_over_suppression() {
    let eq_nan_hpf = AudioEqSpec {
        enabled: true,
        low_cut_hz: Some(f64::NAN),
        low_gain_db: 0.0,
        mid_gain_db: 0.0,
        high_gain_db: 0.0,
    };
    assert!(!eq_nan_hpf.is_active(), "Some(NaN) HPF must not be active");

    let eq_inf_hpf = AudioEqSpec {
        enabled: true,
        low_cut_hz: Some(f64::INFINITY),
        ..AudioEqSpec::default()
    };
    assert!(!eq_inf_hpf.is_active(), "Some(Inf) HPF must not be active");

    let eq_all_inf = AudioEqSpec {
        enabled: true,
        low_cut_hz: None,
        low_gain_db: f64::INFINITY,
        mid_gain_db: f64::NEG_INFINITY,
        high_gain_db: f64::INFINITY,
    };
    assert!(
        !eq_all_inf.is_active(),
        "all-infinite EQ gains must not be active"
    );

    let nr_inf = AudioNoiseReductionSpec {
        enabled: true,
        strength: f64::INFINITY,
        floor_db: -40.0,
    };
    assert!(!nr_inf.is_active(), "Inf NR strength must not be active");

    let rev_inf = AudioReverbSpec {
        enabled: true,
        preset: "room".to_string(),
        wet_mix: f32::INFINITY,
        decay_sec: 2.0,
        damping: 0.5,
        pre_delay_ms: 10.0,
    };
    assert!(
        !rev_inf.is_active(),
        "Inf reverb wet_mix must not be active"
    );

    let echo_inf = AudioEchoSpec {
        enabled: true,
        delay_ms: 250.0,
        feedback: 0.5,
        wet_mix: f32::INFINITY,
        ping_pong: false,
    };
    assert!(!echo_inf.is_active(), "Inf echo wet_mix must not be active");

    let all_non_finite_dsp = ClipAudioDspSpec {
        eq: eq_all_inf,
        noise_reduction: nr_inf,
        reverb: rev_inf,
        echo: echo_inf,
        ..ClipAudioDspSpec::default()
    };
    assert!(!all_non_finite_dsp.has_stateful_dsp());
    assert_eq!(all_non_finite_dsp.spatial_tail_extension_ms(), 0);

    // Mixed non-finite + valid EQ band MUST remain active and process the valid band
    let mixed_eq = AudioEqSpec {
        enabled: true,
        low_cut_hz: Some(f64::NAN),
        low_gain_db: 6.0,
        mid_gain_db: f64::INFINITY,
        high_gain_db: f64::NAN,
    };
    assert!(
        mixed_eq.is_active(),
        "mixed non-finite + valid EQ gain must stay active"
    );
    let dsp_mixed = ClipAudioDspSpec {
        eq: mixed_eq,
        ..ClipAudioDspSpec::default()
    };
    assert!(dsp_mixed.has_stateful_dsp());
    let mut proc = ClipAudioDspProcessor::new(&dsp_mixed, 48_000);
    let mut dry = Vec::new();
    let mut wet = Vec::new();
    for frame in 0..4_800_usize {
        let t = frame as f64 / 48_000.0;
        let s = 0.25 * (2.0 * PI * 80.0 * t).sin();
        let (ol, or) = proc.process_stereo_frame(s, s);
        assert!(ol.is_finite() && or.is_finite());
        if frame >= 2_400 {
            dry.push(s);
            wet.push(ol);
        }
    }
    assert!(
        rms_db(&wet) > rms_db(&dry) + 2.0,
        "valid +6 dB low-shelf must still boost 80 Hz (dry={:.2}, wet={:.2})",
        rms_db(&dry),
        rms_db(&wet)
    );
}

#[test]
fn s1_4_spatial_tail_extension_matches_runtime_sanitization() {
    // Reverb non-finite decay_sec / pre_delay_ms match defaults (1.2 s, 12.0 ms -> 1812 ms)
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let rev_bad_decay = ClipAudioDspSpec {
            reverb: AudioReverbSpec {
                enabled: true,
                preset: "room".to_string(),
                wet_mix: 0.4,
                decay_sec: bad,
                damping: 0.4,
                pre_delay_ms: 12.0,
            },
            ..ClipAudioDspSpec::default()
        };
        assert_eq!(
            rev_bad_decay.spatial_tail_extension_ms(),
            1_812,
            "reverb decay_sec={bad:?} must match runtime fallback 1812 ms"
        );

        let rev_bad_predelay = ClipAudioDspSpec {
            reverb: AudioReverbSpec {
                enabled: true,
                preset: "room".to_string(),
                wet_mix: 0.4,
                decay_sec: 1.2,
                damping: 0.4,
                pre_delay_ms: bad,
            },
            ..ClipAudioDspSpec::default()
        };
        let expected_from_f32_decay = (f64::from(1.2_f32) * 1_500.0 + 12.0).ceil() as u32;
        assert_eq!(
            rev_bad_predelay.spatial_tail_extension_ms(),
            expected_from_f32_decay,
            "reverb pre_delay_ms={bad:?} must match runtime fallback {expected_from_f32_decay} ms"
        );
    }

    // Echo non-finite delay_ms / feedback match defaults (delay_ms=250.0, feedback=0.0 -> 250 ms)
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let echo_bad_delay = ClipAudioDspSpec {
            echo: AudioEchoSpec {
                enabled: true,
                delay_ms: bad,
                feedback: 0.0,
                wet_mix: 0.3,
                ping_pong: false,
            },
            ..ClipAudioDspSpec::default()
        };
        assert_eq!(
            echo_bad_delay.spatial_tail_extension_ms(),
            250,
            "echo delay_ms={bad:?} must match runtime fallback 250 ms"
        );

        let echo_bad_fb = ClipAudioDspSpec {
            echo: AudioEchoSpec {
                enabled: true,
                delay_ms: 200.0,
                feedback: bad,
                wet_mix: 0.3,
                ping_pong: false,
            },
            ..ClipAudioDspSpec::default()
        };
        assert_eq!(
            echo_bad_fb.spatial_tail_extension_ms(),
            200,
            "echo feedback={bad:?} must match runtime fallback 200 ms"
        );
    }

    // Negative finite echo feedback clamps to 0.0 (not negative multiplier!)
    let echo_neg_fb = ClipAudioDspSpec {
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: 200.0,
            feedback: -5.0,
            wet_mix: 0.3,
            ping_pong: false,
        },
        ..ClipAudioDspSpec::default()
    };
    assert_eq!(echo_neg_fb.spatial_tail_extension_ms(), 200);

    // Extreme finite values clamp cleanly and stay <= 6_000 ms
    let extreme_spatial = ClipAudioDspSpec {
        reverb: AudioReverbSpec {
            enabled: true,
            preset: "hall".to_string(),
            wet_mix: 0.5,
            decay_sec: 100.0,
            damping: 0.2,
            pre_delay_ms: 5_000.0,
        },
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: 100_000.0,
            feedback: 10.0,
            wet_mix: 0.5,
            ping_pong: true,
        },
        ..ClipAudioDspSpec::default()
    };
    assert_eq!(extreme_spatial.spatial_tail_extension_ms(), 6_000);
}

#[test]
fn s2_1_noise_gate_does_not_close_on_huge_finite_samples() {
    let spec = ClipAudioDspSpec {
        noise_reduction: AudioNoiseReductionSpec {
            enabled: true,
            strength: 1.0,
            floor_db: -40.0,
        },
        ..ClipAudioDspSpec::default()
    };
    for amp in [1e200_f64, f64::MAX] {
        let mut proc = ClipAudioDspProcessor::new(&spec, 48_000);
        let mut steady_ratios = Vec::new();
        // 48 kHz * 0.060 s = 2_880 frames (>= 50 ms so 5 ms attack settles fully)
        for frame in 0..2_880_usize {
            let s = if frame % 2 == 0 { amp } else { -amp };
            let (ol, or) = proc.process_stereo_frame(s, s);
            assert!(
                ol.is_finite() && or.is_finite(),
                "noise gate leaked non-finite for amp={amp:e} at frame {frame}"
            );
            if frame >= 2_400 {
                steady_ratios.push((ol / s).abs());
            }
        }
        let mean_ratio = steady_ratios.iter().sum::<f64>() / steady_ratios.len() as f64;
        assert!(
            mean_ratio > 0.95,
            "noise gate erroneously closed on huge finite amp={amp:e} (steady gain ratio={mean_ratio:.4})"
        );
    }
}

#[test]
fn s2_2_compressor_limiter_and_brickwall_guard_huge_finite_and_subnormal_rounding() {
    let ceiling = 10_f64.powf(BRICKWALL_LIMITER_CEILING_DB / 20.0);

    // 1. Direct clamp_brickwall_stereo with rounding-overflow trigger and asymmetric pair
    let x_round_over = f64::MAX * (1.0 - 3.0 * 1e-16);
    let (ol, or) = clamp_brickwall_stereo(x_round_over, -x_round_over);
    assert!(ol.is_finite() && or.is_finite());
    assert!(
        ol.abs() <= ceiling && or.abs() <= ceiling,
        "clamp_brickwall_stereo exceeded ceiling: |ol|={:.17} |or|={:.17} ceiling={:.17}",
        ol.abs(),
        or.abs(),
        ceiling
    );
    assert!(ol > 0.9 && or < -0.9, "must preserve non-zero signal");

    let (al, ar) = clamp_brickwall_stereo(f64::MAX, 0.5 * f64::MAX);
    assert!(al.is_finite() && ar.is_finite());
    assert!(al.abs() <= ceiling && ar.abs() <= ceiling);
    assert!(
        ((ar / al) - 0.5).abs() < 1e-6,
        "asymmetric stereo ratio drifted: al={al} ar={ar}"
    );

    // 2. Slow-attack compressor + +24 dB makeup gain
    let spec = ClipAudioDspSpec {
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: -60.0,
            ratio: 20.0,
            attack_ms: 500.0,
            release_ms: 5_000.0,
            makeup_gain_db: 24.0,
        },
        ..ClipAudioDspSpec::default()
    };

    // Finite-pass case (1e307 * 15.8489 < f64::MAX), overflow cases (1.2e307, f64::MAX, -f64::MAX)
    for (label, l, r, expected_ratio) in [
        ("1e307_finite", 1e307_f64, 0.5e307_f64, 0.5_f64),
        ("1.2e307_overflow", 1.2e307_f64, 0.6e307_f64, 0.5_f64),
        ("f64_max_asym", f64::MAX, 0.5 * f64::MAX, 0.5_f64),
        ("neg_f64_max", -f64::MAX, -f64::MAX, 1.0_f64),
    ] {
        let mut proc = ClipAudioDspProcessor::new(&spec, 48_000);
        let (out_l, out_r) = proc.process_stereo_frame(l, r);
        assert!(
            out_l.is_finite() && out_r.is_finite(),
            "{label}: non-finite output ({out_l}, {out_r})"
        );
        assert!(
            out_l.abs() > 0.5 && out_r.abs() > 0.25,
            "{label}: output silently collapsed to near-zero ({out_l}, {out_r})"
        );
        assert!(
            out_l.abs() <= ceiling && out_r.abs() <= ceiling,
            "{label}: output exceeded brickwall ceiling ({out_l}, {out_r} vs {ceiling})"
        );
        assert!(
            ((out_r / out_l) - expected_ratio).abs() < 1e-6,
            "{label}: stereo ratio lost ({out_l}, {out_r})"
        );
    }
}

#[test]
fn s2_3_pitch_shift_extreme_buffers_and_neg_zero_canonicalization() {
    // Pitch shift empty, 1 sample, odd length, 1 frame, extreme semitones & sample rates
    let empty: Vec<f32> = vec![];
    assert!(pitch_shift_stereo_pcm(&empty, 48_000, 5.0).is_empty());
    assert!(pitch_shift_stereo_pcm(&[0.5], 48_000, 5.0).is_empty());
    let odd = pitch_shift_stereo_pcm(&[0.2, -0.2, 0.9], 48_000, 5.0);
    assert_eq!(odd.len(), 2);
    assert!(odd.iter().all(|s| s.is_finite()));
    let one_frame = pitch_shift_stereo_pcm(&[0.3, -0.3], 48_000, 12.0);
    assert_eq!(one_frame.len(), 2);
    assert!(one_frame.iter().all(|s| s.is_finite()));

    let wave: Vec<f32> = (0..256)
        .flat_map(|i| {
            let s = (0.3 * (i as f64 * 0.08).sin()) as f32;
            [s, -s]
        })
        .collect();
    for sr in [0_u32, 1, 100, 48_000, 384_000, u32::MAX] {
        for st in [
            -12.0_f32,
            12.0,
            -100.0,
            100.0,
            -0.0,
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
        ] {
            let out = pitch_shift_stereo_pcm(&wave, sr, st);
            assert_eq!(out.len(), wave.len(), "sr={sr} st={st:?}");
            assert!(
                out.iter().all(|s| s.is_finite()),
                "pitch shift non-finite for sr={sr} st={st:?}"
            );
        }
    }

    // Extreme EQ/echo/reverb/comp parameters (cutoff >= Nyquist, 0ms, feedback=1.5, damping NaN)
    let extreme_dsp = ClipAudioDspSpec {
        eq: AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(96_000.0),
            low_gain_db: 24.0,
            mid_gain_db: -24.0,
            high_gain_db: 24.0,
        },
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: -60.0,
            ratio: 20.0,
            attack_ms: 0.0,
            release_ms: 0.0,
            makeup_gain_db: 12.0,
        },
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: 0.0,
            feedback: 1.5,
            wet_mix: 0.5,
            ping_pong: true,
        },
        reverb: AudioReverbSpec {
            enabled: true,
            preset: "ambient".to_string(),
            wet_mix: 0.5,
            decay_sec: 6.0,
            damping: f32::NAN,
            pre_delay_ms: 0.0,
        },
        ..ClipAudioDspSpec::default()
    };
    for sr in [0_u32, 1, 100, 48_000] {
        let mut proc = ClipAudioDspProcessor::new(&extreme_dsp, sr);
        for i in 0..256 {
            let s = if i == 0 { 1.0 } else { 0.0 };
            let (ol, or) = proc.process_stereo_frame(s, -s);
            assert!(ol.is_finite() && or.is_finite());
        }
    }

    // -0.0 canonicalization in evaluators
    let vol_neg_zero = vec![
        AudioVolumeKeyframe {
            time_ms: 0,
            gain_db: -0.0,
            interpolation: AudioVolumeInterpolation::Linear,
        },
        AudioVolumeKeyframe::linear(1_000, -0.0),
    ];
    let v_db = evaluate_volume_keyframes_db(&vol_neg_zero, -0.0);
    assert_eq!(v_db, 0.0);
    assert!(
        !v_db.is_sign_negative(),
        "evaluate_volume_keyframes_db must not return -0.0"
    );
    let v_gain = evaluate_volume_keyframes_gain(&vol_neg_zero, -0.0);
    assert!((v_gain - 1.0).abs() < 1e-12);

    let pan_neg_zero = vec![
        AudioPanKeyframe::linear(0, -0.0),
        AudioPanKeyframe::linear(1_000, -0.0),
    ];
    let pan_v = evaluate_pan_keyframes(&pan_neg_zero, -0.0);
    assert_eq!(pan_v, 0.0);
    assert!(
        !pan_v.is_sign_negative(),
        "evaluate_pan_keyframes must not return -0.0"
    );
    let (gl, gr) = constant_power_pan_gains(-0.0);
    assert!(gl.is_finite() && gr.is_finite() && (gl - gr).abs() < 1e-12);
    assert!(equal_power_fade_in(-0.0).is_finite() && !equal_power_fade_in(-0.0).is_sign_negative());
    assert!(equal_power_fade_out(-0.0).is_finite());

    // split_at boundary points must never emit -0.0 or NaN; existing exact-split NaN remains compatible
    let split_src = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(0, -0.0),
            AudioVolumeKeyframe::linear(1_000, -0.0),
        ],
        pan_keyframes: vec![
            AudioPanKeyframe::linear(0, -0.0),
            AudioPanKeyframe::linear(1_000, -0.0),
        ],
        ..ClipAudioDspSpec::default()
    };
    let (left, right) = split_src.split_at(500, 500);
    let lb = left.volume_keyframes.last().expect("left vol boundary");
    let rb = right.volume_keyframes.first().expect("right vol boundary");
    assert!(lb.gain_db.is_finite() && !lb.gain_db.is_sign_negative());
    assert!(rb.gain_db.is_finite() && !rb.gain_db.is_sign_negative());
    let lpb = left.pan_keyframes.last().expect("left pan boundary");
    let rpb = right.pan_keyframes.first().expect("right pan boundary");
    assert!(lpb.pan.is_finite() && !lpb.pan.is_sign_negative());
    assert!(rpb.pan.is_finite() && !rpb.pan.is_sign_negative());

    // Exact-timestamp NaN preserved for backwards compat, excluded during evaluation
    let exact_nan_split = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(0, -6.0),
            AudioVolumeKeyframe::linear(500, f64::NAN),
            AudioVolumeKeyframe::linear(1_000, 0.0),
        ],
        ..ClipAudioDspSpec::default()
    };
    let (l_nan, r_nan) = exact_nan_split.split_at(500, 500);
    assert!(l_nan.volume_keyframes.iter().any(|k| k.gain_db.is_nan()));
    assert!(r_nan.volume_keyframes.iter().any(|k| k.gain_db.is_nan()));
    assert!(evaluate_volume_keyframes_db(&l_nan.volume_keyframes, 0.5).is_finite());
    assert!(evaluate_volume_keyframes_db(&r_nan.volume_keyframes, 0.0).is_finite());
}

#[test]
fn s3_1_base_color_adjustment_direct_boundaries() {
    let base = build_rich_test_rgba(4, 3, &[0xDE, 0xAD, 0xBE]);
    let mut empty: Vec<u8> = vec![];
    apply_base_color_adjustment_rgba(
        &mut empty,
        &ClipColorAdjustment {
            exposure: 2.0,
            ..ClipColorAdjustment::default()
        },
    );
    assert!(empty.is_empty());

    // -0.0 and non-finite leave buffer unchanged
    for adj in [
        ClipColorAdjustment {
            exposure: -0.0,
            contrast: -0.0,
            highlights: -0.0,
            shadows: -0.0,
            saturation: -0.0,
            temperature: -0.0,
            tint: -0.0,
        },
        ClipColorAdjustment {
            exposure: f64::NAN,
            contrast: f64::INFINITY,
            highlights: f64::NEG_INFINITY,
            shadows: f64::NAN,
            saturation: f64::INFINITY,
            temperature: f64::NEG_INFINITY,
            tint: f64::NAN,
        },
    ] {
        let mut buf = base.clone();
        apply_base_color_adjustment_rgba(&mut buf, &adj);
        assert_eq!(buf, base);
    }

    // Extreme finite matches clamped boundary
    let mut ext = base.clone();
    let mut bound = base.clone();
    apply_base_color_adjustment_rgba(
        &mut ext,
        &ClipColorAdjustment {
            exposure: 1e9,
            contrast: -1e9,
            highlights: 1e9,
            shadows: -1e9,
            saturation: 1e9,
            temperature: -1e9,
            tint: 1e9,
        },
    );
    apply_base_color_adjustment_rgba(
        &mut bound,
        &ClipColorAdjustment {
            exposure: 5.0,
            contrast: -1.0,
            highlights: 1.0,
            shadows: -1.0,
            saturation: 1.0,
            temperature: -1.0,
            tint: 1.0,
        },
    );
    assert_eq!(ext, bound);
    assert_alpha_and_tail_preserved(&base, &ext, 12, "base_color_extreme");
}

#[test]
fn s3_2_color_curves_all_edge_configurations() {
    let base = build_rich_test_rgba(6, 2, &[0x11, 0x22, 0x33]);

    // All non-finite points must be exact no-op
    let all_bad = vec![
        ColorCurvePoint {
            x: f64::NAN,
            y: 0.8,
        },
        ColorCurvePoint {
            x: f64::INFINITY,
            y: -0.5,
        },
        ColorCurvePoint {
            x: 0.5,
            y: f64::NEG_INFINITY,
        },
    ];
    let mut out_bad = base.clone();
    apply_color_curves_rgba(
        &mut out_bad,
        &ColorCurvesSpec {
            enabled: true,
            preset_id: None,
            hue_vs_hue: all_bad.clone(),
            hue_vs_sat: all_bad.clone(),
            hue_vs_lum: all_bad.clone(),
            lum_vs_sat: all_bad,
        },
    );
    assert_eq!(out_bad, base);

    // Empty / 1-point / duplicates / periodic wrap / unsorted / out-of-range / steep / -0.0
    let wild_curves = [
        vec![],
        vec![ColorCurvePoint { x: 0.3, y: 0.7 }],
        vec![
            ColorCurvePoint { x: 0.5, y: -1.0 },
            ColorCurvePoint { x: 0.5, y: 1.0 },
            ColorCurvePoint { x: 0.501, y: -0.5 },
        ],
        vec![
            ColorCurvePoint { x: 0.0, y: 0.4 },
            ColorCurvePoint { x: 0.999, y: -0.4 },
            ColorCurvePoint { x: 0.5, y: 0.2 },
        ],
        vec![
            ColorCurvePoint { x: 10.0, y: 100.0 },
            ColorCurvePoint {
                x: -10.0,
                y: -100.0,
            },
            ColorCurvePoint { x: -0.0, y: 0.5 },
            ColorCurvePoint { x: 0.004, y: -0.9 },
            ColorCurvePoint { x: 0.008, y: 0.9 },
        ],
    ];
    for (idx, pts) in wild_curves.iter().enumerate() {
        let mut buf = base.clone();
        apply_color_curves_rgba(
            &mut buf,
            &ColorCurvesSpec {
                enabled: true,
                preset_id: None,
                hue_vs_hue: pts.clone(),
                hue_vs_sat: pts.clone(),
                hue_vs_lum: pts.clone(),
                lum_vs_sat: pts.clone(),
            },
        );
        assert_alpha_and_tail_preserved(&base, &buf, 12, &format!("curve_case_{idx}"));
    }
}

#[test]
fn s3_3_hsl_qualifier_hue_wrap_negative_inverted_and_zero_softness() {
    let base = build_rich_test_rgba(6, 2, &[0xCA, 0xFE]);

    let run_hsl = |hue_center_deg: f64, sat_pair: (f64, f64), lum_pair: (f64, f64)| -> Vec<u8> {
        let mut buf = base.clone();
        apply_hsl_qualifier_rgba(
            &mut buf,
            6,
            2,
            &HslQualifierSpec {
                enabled: true,
                hue_center_deg,
                hue_width_deg: 50.0,
                hue_softness_deg: 0.0,
                sat_min: sat_pair.0,
                sat_max: sat_pair.1,
                sat_softness: 0.0,
                lum_min: lum_pair.0,
                lum_max: lum_pair.1,
                lum_softness: 0.0,
                invert: false,
                show_matte_overlay: false,
                grade: HslQualifierGrade {
                    hue_shift_deg: 75.0,
                    saturation: 0.3,
                    exposure: 0.5,
                    temperature: 0.2,
                },
            },
            false,
        );
        assert_alpha_and_tail_preserved(&base, &buf, 12, "hsl_qualifier");
        buf
    };

    // Hue wrap equivalences: 0 == 360 == -360 == -0.0 == NaN == ±Inf
    let ref_0 = run_hsl(0.0, (0.2, 1.0), (0.1, 0.9));
    for eq_hue in [
        360.0,
        -360.0,
        -0.0,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ] {
        assert_eq!(
            run_hsl(eq_hue, (0.2, 1.0), (0.1, 0.9)),
            ref_0,
            "hue_center_deg={eq_hue:?} must match 0.0 pixel-for-pixel"
        );
    }
    assert_eq!(
        run_hsl(-10.0, (0.2, 1.0), (0.1, 0.9)),
        run_hsl(350.0, (0.2, 1.0), (0.1, 0.9))
    );
    assert_eq!(
        run_hsl(725.0, (0.2, 1.0), (0.1, 0.9)),
        run_hsl(5.0, (0.2, 1.0), (0.1, 0.9))
    );

    // Inverted sat/lum ranges with zero softness must match ascending ranges exactly
    let normal_range = run_hsl(120.0, (0.2, 0.95), (0.15, 0.85));
    let inverted_range = run_hsl(120.0, (0.95, 0.2), (0.85, 0.15));
    assert_eq!(inverted_range, normal_range);
}

#[test]
fn s3_4_power_window_extreme_geometry_rotation_and_overlay_suppression() {
    let base = build_rich_test_rgba(8, 6, &[0x5A, 0xA5, 0xFF]);

    for shape in [
        PowerWindowShape::Oval,
        PowerWindowShape::Rectangle,
        PowerWindowShape::Linear,
    ] {
        let run_pw = |cx: f64,
                      cy: f64,
                      rx: f64,
                      ry: f64,
                      rot: f64,
                      feather: f64,
                      include_ov: bool|
         -> Vec<u8> {
            let mut buf = base.clone();
            apply_power_window_rgba(
                &mut buf,
                8,
                6,
                &PowerWindowSpec {
                    enabled: true,
                    shape,
                    center_x: cx,
                    center_y: cy,
                    radius_x: rx,
                    radius_y: ry,
                    rotation_deg: rot,
                    feather,
                    invert: false,
                    show_mask_overlay: true,
                    grade: PowerWindowGrade {
                        exposure: 0.8,
                        contrast: 0.3,
                        saturation: 0.2,
                        temperature: -0.2,
                    },
                },
                include_ov,
            );
            assert_alpha_and_tail_preserved(&base, &buf, 48, "power_window");
            buf
        };

        let ref_rot = run_pw(0.5, 0.5, 0.35, 0.18, 0.0, 0.05, false);
        for eq_rot in [
            360.0,
            -720.0,
            -0.0,
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
        ] {
            assert_eq!(
                run_pw(0.5, 0.5, 0.35, 0.18, eq_rot, 0.05, false),
                ref_rot,
                "shape={shape:?} rotation_deg={eq_rot:?} must match 0.0"
            );
        }
        // Extreme finite rotation & zero/negative/non-finite radius/feather/center
        let _ = run_pw(f64::NAN, f64::INFINITY, 0.0, -0.5, 1e308, 0.0, false);
        assert_eq!(
            run_pw(f64::NAN, f64::INFINITY, 0.35, 0.18, 0.0, 0.05, false),
            ref_rot,
            "non-finite center must fall back to 0.5"
        );
        // Overlay must change preview vs export
        let with_ov = run_pw(0.5, 0.5, 0.35, 0.18, 0.0, 0.05, true);
        assert_ne!(
            with_ov, ref_rot,
            "overlay must be suppressed when include_preview_overlays=false"
        );
    }

    // Non-finite / extreme grade fields with overlay off
    let mut bad_grade = base.clone();
    apply_power_window_rgba(
        &mut bad_grade,
        8,
        6,
        &PowerWindowSpec {
            enabled: true,
            grade: PowerWindowGrade {
                exposure: f64::NAN,
                contrast: f64::INFINITY,
                saturation: f64::NEG_INFINITY,
                temperature: f64::NAN,
            },
            show_mask_overlay: true,
            ..PowerWindowSpec::default()
        },
        false,
    );
    assert_eq!(bad_grade, base);
}

#[test]
fn s3_5_node_graph_anomalies_validation_and_parallel_modes() {
    let base = build_rich_test_rgba(6, 4, &[0x99]);
    let custom_luts = BTreeMap::new();
    let neutral = ClipColorAdjustment::default();

    // >8 nodes must be rejected by validate()
    let too_many_nodes = ClipAdvancedColorSpec {
        node_graph: Some(ColorNodeGraphSpec {
            nodes: (0..9)
                .map(|i| ColorPipelineNode {
                    id: format!("dup_node_{i}"),
                    kind: ColorNodeKind::SerialCustom,
                    label: "custom".to_string(),
                    bypassed: false,
                    removable: true,
                    grade_delta: Some(SerialCustomGradeDelta::default()),
                    role_hint: None,
                })
                .collect(),
            ..ColorNodeGraphSpec::default()
        }),
        ..ClipAdvancedColorSpec::default()
    };
    assert!(too_many_nodes.validate().is_err());

    let pw = PowerWindowSpec {
        enabled: true,
        grade: PowerWindowGrade {
            exposure: 0.7,
            ..PowerWindowGrade::default()
        },
        ..PowerWindowSpec::default()
    };
    let hsl = HslQualifierSpec {
        enabled: true,
        hue_center_deg: 120.0,
        grade: HslQualifierGrade {
            hue_shift_deg: 40.0,
            ..HslQualifierGrade::default()
        },
        ..HslQualifierSpec::default()
    };

    let graphs = [
        // Empty nodes + dangling selected_node_id
        ColorNodeGraphSpec {
            nodes: vec![],
            selected_node_id: Some("missing".to_string()),
            topology: ColorNodeTopology::Serial,
            ..ColorNodeGraphSpec::default()
        },
        // Duplicate IDs and duplicate Primary kind (one active, one bypassed)
        ColorNodeGraphSpec {
            nodes: vec![
                ColorPipelineNode {
                    id: "same_id".to_string(),
                    kind: ColorNodeKind::Primary,
                    label: "P1".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "same_id".to_string(),
                    kind: ColorNodeKind::Primary,
                    label: "P2".to_string(),
                    bypassed: true,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
            ],
            selected_node_id: Some("nonexistent".to_string()),
            topology: ColorNodeTopology::Parallel,
            ..ColorNodeGraphSpec::default()
        },
        // Parallel with all bypassed
        ColorNodeGraphSpec {
            topology: ColorNodeTopology::Parallel,
            nodes: vec![
                ColorPipelineNode {
                    id: "pw".to_string(),
                    kind: ColorNodeKind::PowerWindow,
                    label: "PW".to_string(),
                    bypassed: true,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "hsl".to_string(),
                    kind: ColorNodeKind::HslQualifier,
                    label: "HSL".to_string(),
                    bypassed: true,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
            ],
            ..ColorNodeGraphSpec::default()
        },
        // Parallel with only PW bypassed
        ColorNodeGraphSpec {
            topology: ColorNodeTopology::Parallel,
            nodes: vec![
                ColorPipelineNode {
                    id: "pw".to_string(),
                    kind: ColorNodeKind::PowerWindow,
                    label: "PW".to_string(),
                    bypassed: true,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
                ColorPipelineNode {
                    id: "hsl".to_string(),
                    kind: ColorNodeKind::HslQualifier,
                    label: "HSL".to_string(),
                    bypassed: false,
                    removable: false,
                    grade_delta: None,
                    role_hint: None,
                },
            ],
            ..ColorNodeGraphSpec::default()
        },
    ];

    for (idx, g) in graphs.into_iter().enumerate() {
        let spec = ClipAdvancedColorSpec {
            node_graph: Some(g),
            power_window: Some(pw.clone()),
            hsl_qualifier: Some(hsl.clone()),
            ..ClipAdvancedColorSpec::default()
        };
        let mut buf = base.clone();
        apply_clip_color_pipeline_rgba(
            &mut buf,
            6,
            4,
            &neutral,
            Some(&spec),
            &custom_luts,
            0,
            false,
        );
        assert_alpha_and_tail_preserved(&base, &buf, 24, &format!("node_graph_{idx}"));
    }
}

#[test]
fn s3_6_film_look_minimal_dims_extreme_values_and_zero_or_overflow_dims() {
    for (w, h, tail) in [
        (1_usize, 1_usize, vec![0x77_u8]),
        (3, 1, vec![0x77, 0x88]),
        (1, 3, vec![0x77, 0x88, 0x99]),
    ] {
        let base = build_rich_test_rgba(w, h, &tail);
        for (preset, grain_size) in [
            (Some(" silver_bw ".to_string()), FilmGrainSize::Gauge35mm),
            (Some("cinema_2383".to_string()), FilmGrainSize::Gauge16mm),
            (None, FilmGrainSize::Gauge8mm),
        ] {
            let spec = FilmLookSpec {
                enabled: true,
                preset_id: preset,
                halation_strength: 1.0,
                halation_threshold: 0.98,
                halation_spread: 1.0,
                halation_hue_shift: f64::NAN,
                bloom_strength: 1.0,
                bloom_radius: 1.0,
                grain_amount: 1.0,
                grain_size,
                warmth: 1.0,
                shadow_fade: 0.35,
                vignette: 1.0,
                split_tone: f64::NAN,
                monochrome: false,
            };
            let seed = film_grain_frame_seed(u32::MAX, u32::MAX);
            let mut run1 = base.clone();
            let mut run2 = base.clone();
            apply_film_look_rgba(&mut run1, w as u32, h as u32, &spec, seed);
            apply_film_look_rgba(&mut run2, w as u32, h as u32, &spec, seed);
            assert_eq!(run1, run2, "film look must be deterministic");
            assert_alpha_and_tail_preserved(&base, &run1, w * h, &format!("film_{w}x{h}"));
        }
    }

    // Extreme film_grain_frame_seed values must not panic
    let _ = film_grain_frame_seed(0, 0);
    let _ = film_grain_frame_seed(u32::MAX, 0);
    let _ = film_grain_frame_seed(u32::MAX, u32::MAX);

    // Zero / overflow dimensions across all spatial color APIs must immediately return untouched
    let sentinel = build_rich_test_rgba(2, 1, &[0xAB]);
    let custom_luts = BTreeMap::new();
    let neutral = ClipColorAdjustment::default();
    let active_pw = PowerWindowSpec {
        enabled: true,
        grade: PowerWindowGrade {
            exposure: 1.0,
            ..PowerWindowGrade::default()
        },
        ..PowerWindowSpec::default()
    };
    let active_hsl = HslQualifierSpec {
        enabled: true,
        grade: HslQualifierGrade {
            hue_shift_deg: 60.0,
            ..HslQualifierGrade::default()
        },
        ..HslQualifierSpec::default()
    };
    let active_film = FilmLookSpec {
        enabled: true,
        halation_strength: 0.8,
        bloom_strength: 0.8,
        grain_amount: 0.5,
        ..FilmLookSpec::default()
    };
    let active_adv = ClipAdvancedColorSpec {
        node_graph: Some(ColorNodeGraphSpec {
            topology: ColorNodeTopology::Parallel,
            ..ColorNodeGraphSpec::default()
        }),
        power_window: Some(active_pw.clone()),
        hsl_qualifier: Some(active_hsl.clone()),
        film_look: Some(active_film.clone()),
        ..ClipAdvancedColorSpec::default()
    };

    for (w, h) in [(0_u32, 0_u32), (0, 8), (8, 0), (u32::MAX, u32::MAX)] {
        let mut b1 = sentinel.clone();
        apply_power_window_rgba(&mut b1, w, h, &active_pw, true);
        assert_eq!(b1, sentinel, "pw {w}x{h}");

        let mut b2 = sentinel.clone();
        apply_hsl_qualifier_rgba(&mut b2, w, h, &active_hsl, true);
        assert_eq!(b2, sentinel, "hsl {w}x{h}");

        let mut b3 = sentinel.clone();
        apply_film_look_rgba(&mut b3, w, h, &active_film, 42);
        assert_eq!(b3, sentinel, "film {w}x{h}");

        let mut b4 = sentinel.clone();
        apply_clip_color_pipeline_rgba(
            &mut b4,
            w,
            h,
            &neutral,
            Some(&active_adv),
            &custom_luts,
            42,
            true,
        );
        assert_eq!(b4, sentinel, "pipeline {w}x{h}");
    }
}
