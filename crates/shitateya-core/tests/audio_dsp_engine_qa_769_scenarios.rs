use std::f64::consts::PI;
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::features::audio_dsp::adapters::FfmpegAudioProcessor;
use shitateya_core::features::audio_dsp::application::flows::AudioDspFlows;
use shitateya_core::features::audio_dsp::application::ports::{
    AudioAnalysisWindow, AudioProcessRequest, AudioProcessorPort,
};
use shitateya_core::features::audio_dsp::domain::{
    build_ffmpeg_audio_filter_chain, builtin_audio_dsp_presets, compute_eq_frequency_response,
    AudioDspChain, AudioDspError, AudioDspPreset, AudioDspPresetId, AutomationCurve,
    AutomationPoint, EqBand, ParametricEq6Band,
};
use shitateya_core::features::timeline::domain::{
    clamp_brickwall_stereo, constant_power_pan_gains, equal_power_fade_in, equal_power_fade_out,
    evaluate_pan_keyframes, evaluate_volume_keyframes_db, evaluate_volume_keyframes_gain,
    pitch_shift_stereo_pcm, AudioCompressorSpec, AudioEchoSpec, AudioEqSpec,
    AudioNoiseReductionSpec, AudioPanKeyframe, AudioReverbSpec, AudioVolumeKeyframe,
    ClipAudioDspProcessor, ClipAudioDspSpec, BRICKWALL_LIMITER_CEILING_DB, MAX_VOLUME_KEYFRAME_DB,
    MIN_VOLUME_KEYFRAME_DB,
};
use shitateya_core::media_binaries::{media_command, MediaBinary};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempAudioQaDir {
    root: PathBuf,
}

impl TempAudioQaDir {
    fn new(label: &str) -> Self {
        let id = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_audio_dsp_qa_769_{label}_{}_{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("temp QA directory should be created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempAudioQaDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn generate_wav(path: &PathBuf, lavfi_graph: &str, sample_rate: u32, stereo: bool) {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("ffmpeg must resolve");
    let channels = if stereo { "2" } else { "1" };
    cmd.stdin(Stdio::null())
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
        ])
        .arg(lavfi_graph)
        .args([
            "-ar",
            &sample_rate.to_string(),
            "-ac",
            channels,
            "-c:a",
            "pcm_s16le",
        ])
        .arg(path);
    let output = cmd.output().expect("ffmpeg should execute");
    assert!(
        output.status.success(),
        "failed to generate wav ({lavfi_graph}): {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn generate_filter_complex_wav(
    path: &PathBuf,
    filter_complex: &str,
    sample_rate: u32,
    duration_sec: f64,
) {
    let mut cmd: Command = media_command(MediaBinary::Ffmpeg).expect("ffmpeg must resolve");
    cmd.stdin(Stdio::null())
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-filter_complex",
        ])
        .arg(filter_complex)
        .args([
            "-map",
            "[out]",
            "-t",
            &format!("{duration_sec:.3}"),
            "-ar",
            &sample_rate.to_string(),
            "-c:a",
            "pcm_s16le",
        ])
        .arg(path);
    let output = cmd.output().expect("ffmpeg should execute");
    assert!(
        output.status.success(),
        "failed to generate composite wav: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn rms_db(samples: &[f64]) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let mean_sq = samples.iter().map(|s| s * s).sum::<f64>() / samples.len() as f64;
    let rms = mean_sq.sqrt();
    if rms <= 1e-6 {
        -120.0
    } else {
        20.0 * rms.log10()
    }
}

fn estimate_dominant_freq_hz(interleaved_stereo: &[f32], sample_rate: u32) -> f64 {
    let frames = interleaved_stereo.len() / 2;
    let sr = f64::from(sample_rate);
    let mut best_freq = 0.0;
    let mut best_energy = -1.0_f64;
    let mut freq = 200.0;
    while freq <= 1_200.0 {
        let omega = 2.0 * PI * freq / sr;
        let coeff = 2.0 * omega.cos();
        let mut s_prev = 0.0_f64;
        let mut s_prev2 = 0.0_f64;
        for pair in interleaved_stereo.as_chunks::<2>().0.iter().take(frames) {
            let x = 0.5 * (f64::from(pair[0]) + f64::from(pair[1]));
            let s = x + coeff * s_prev - s_prev2;
            s_prev2 = s_prev;
            s_prev = s;
        }
        let energy = s_prev2 * s_prev2 + s_prev * s_prev - coeff * s_prev * s_prev2;
        if energy > best_energy {
            best_energy = energy;
            best_freq = freq;
        }
        freq += 2.0;
    }
    best_freq
}

fn assert_filter_plan_syntax_safe(filter_chain: &str, label: &str) {
    assert!(
        !filter_chain.trim().is_empty(),
        "{label}: filter chain must not be empty"
    );
    let lower = filter_chain.to_ascii_lowercase();
    assert!(
        !lower.contains("nan"),
        "{label}: filter chain contains NaN: {filter_chain}"
    );
    assert!(
        !lower.contains("inf"),
        "{label}: filter chain contains inf: {filter_chain}"
    );
    assert!(
        !filter_chain.starts_with(',')
            && !filter_chain.ends_with(',')
            && !filter_chain.contains(",,"),
        "{label}: filter chain contains empty/dangling comma: {filter_chain}"
    );
}

#[test]
fn s1_eq_frequency_response_and_validation_guard_non_finite_and_nyquist_bounds() {
    let mut bad_eq = ParametricEq6Band {
        enabled: true,
        ..ParametricEq6Band::default()
    };
    *bad_eq.high_pass_mut() = EqBand::high_pass(f64::NAN, f64::INFINITY, true);
    *bad_eq.low_shelf_mut() = EqBand::low_shelf(120.0, 1_000.0, 0.0, true);
    *bad_eq.peak_low_mid_mut() = EqBand::peak(400.0, f64::NAN, 1.0, true);
    *bad_eq.peak_mid_mut() = EqBand::peak(1_000.0, f64::INFINITY, -2.0, true);
    *bad_eq.peak_high_mid_mut() = EqBand::peak(3_000.0, -1_000.0, 1e-308, true);
    *bad_eq.high_shelf_mut() = EqBand::high_shelf(f64::NEG_INFINITY, 12.0, f64::NAN, true);

    let probe_freqs = [
        f64::NAN,
        f64::NEG_INFINITY,
        -10.0,
        0.0,
        100.0,
        8_000.0,
        20_000.0,
        f64::INFINITY,
    ];
    let bad_curve = compute_eq_frequency_response(&bad_eq, 16_000, &probe_freqs);
    assert_eq!(bad_curve.len(), probe_freqs.len());
    for pt in &bad_curve {
        assert!(
            pt.magnitude_db.is_finite(),
            "non-finite EQ magnitude leaked for freq {}: {}",
            pt.frequency_hz,
            pt.magnitude_db
        );
    }

    // Valid EQ evaluated above Nyquist (20 kHz @ 16 kHz SR) must clamp cleanly to Nyquist (8 kHz)
    let mut valid_eq = ParametricEq6Band {
        enabled: true,
        ..ParametricEq6Band::default()
    };
    *valid_eq.high_shelf_mut() = EqBand::high_shelf(4_000.0, 8.0, 0.707, true);
    *valid_eq.high_pass_mut() = EqBand::high_pass(120.0, 0.707, true);
    let nyquist_curve =
        compute_eq_frequency_response(&valid_eq, 16_000, &[8_000.0, 12_000.0, 20_000.0]);
    for pt in &nyquist_curve {
        assert!(pt.magnitude_db.is_finite());
    }
    assert!(
        nyquist_curve[0].magnitude_db.abs() > 1.0,
        "expected non-trivial Nyquist response to verify clamping is not zero-flattened, got {}",
        nyquist_curve[0].magnitude_db
    );
    assert!(
        (nyquist_curve[1].magnitude_db - nyquist_curve[0].magnitude_db).abs() < 1e-9,
        "12 kHz @ 16 kHz SR should clamp to Nyquist 8 kHz (got {} vs {})",
        nyquist_curve[1].magnitude_db,
        nyquist_curve[0].magnitude_db
    );
    assert!(
        (nyquist_curve[2].magnitude_db - nyquist_curve[0].magnitude_db).abs() < 1e-9,
        "20 kHz @ 16 kHz SR should clamp to Nyquist 8 kHz (got {} vs {})",
        nyquist_curve[2].magnitude_db,
        nyquist_curve[0].magnitude_db
    );

    // EqBand::validate must reject non-finite or non-positive nyquist_hz
    let valid_band = EqBand::peak(1_000.0, 0.0, 1.0, true);
    for bad_nyquist in [f64::NAN, 0.0, -1.0, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(
            matches!(
                valid_band.validate(0, bad_nyquist),
                Err(AudioDspError::InvalidConfig(_))
            ),
            "EqBand::validate must reject nyquist_hz={bad_nyquist}"
        );
    }

    // ParametricEq6Band::validate must reject out-of-range sample rates
    for bad_sr in [0_u32, 7_999, 192_001] {
        assert!(
            matches!(
                valid_eq.validate(bad_sr),
                Err(AudioDspError::InvalidConfig(_))
            ),
            "ParametricEq6Band::validate must reject sample_rate_hz={bad_sr}"
        );
    }
}

#[test]
fn s2_automation_evaluation_and_gain_helpers_survive_unsorted_duplicate_and_non_finite_inputs() {
    // 1. audio_dsp::AutomationCurve
    let unsorted_curve = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 2_000,
            value: 0.0,
        },
        AutomationPoint {
            time_ms: 0,
            value: -6.0,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: -3.0,
        },
    ]);
    assert!(
        unsorted_curve.validate("vol", -96.0, 24.0).is_err(),
        "validate must keep rejecting unsorted"
    );
    let v500 = unsorted_curve
        .evaluate_at_ms(500)
        .expect("unsorted curve should still evaluate");
    let v1500 = unsorted_curve
        .evaluate_at_ms(1_500)
        .expect("unsorted curve should still evaluate");
    assert!(
        (v500 - (-4.5)).abs() < 1e-6,
        "expected -4.5 dB at 500 ms, got {v500}"
    );
    assert!(
        (v1500 - (-1.5)).abs() < 1e-6,
        "expected -1.5 dB at 1500 ms, got {v1500}"
    );

    let dup_curve = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -10.0,
        },
        AutomationPoint {
            time_ms: 500,
            value: -4.0,
        },
        AutomationPoint {
            time_ms: 500,
            value: 2.0,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: 0.0,
        },
    ]);
    assert!(
        dup_curve.validate("vol", -96.0, 24.0).is_err(),
        "validate must keep rejecting duplicates"
    );
    let dup_val = dup_curve
        .evaluate_at_ms(500)
        .expect("dup curve should evaluate");
    assert!(dup_val.is_finite());

    let partial_nan_curve = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -6.0,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: f64::NAN,
        },
        AutomationPoint {
            time_ms: 2_000,
            value: 0.0,
        },
    ]);
    let mid_clean = partial_nan_curve
        .evaluate_at_ms(1_000)
        .expect("partial NaN curve should skip NaN");
    assert!(
        (mid_clean - (-3.0)).abs() < 1e-6,
        "expected -3.0 dB skipping NaN, got {mid_clean}"
    );

    let all_nan_curve = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: f64::NAN,
        },
        AutomationPoint {
            time_ms: 1_000,
            value: f64::NAN,
        },
    ]);
    assert_eq!(all_nan_curve.evaluate_at_ms(500), None);

    // 2. timeline::domain::audio_dsp volume/pan keyframe evaluators
    let unsorted_vol = vec![
        AudioVolumeKeyframe::linear(2_000, 0.0),
        AudioVolumeKeyframe::linear(0, -6.0),
        AudioVolumeKeyframe::linear(1_000, -3.0),
    ];
    let spec_unsorted = ClipAudioDspSpec {
        volume_keyframes: unsorted_vol.clone(),
        ..ClipAudioDspSpec::default()
    };
    assert!(
        spec_unsorted.validate(3_000).is_err(),
        "ClipAudioDspSpec::validate must reject unsorted"
    );
    assert!((evaluate_volume_keyframes_db(&unsorted_vol, 0.5) - (-4.5)).abs() < 1e-6);
    assert!((evaluate_volume_keyframes_db(&unsorted_vol, 1.5) - (-1.5)).abs() < 1e-6);
    assert!((evaluate_volume_keyframes_db(&unsorted_vol, f64::NEG_INFINITY) - (-6.0)).abs() < 1e-6);
    assert!((evaluate_volume_keyframes_db(&unsorted_vol, f64::INFINITY) - 0.0).abs() < 1e-6);
    assert!((evaluate_volume_keyframes_db(&unsorted_vol, f64::NAN) - 0.0).abs() < 1e-6);
    assert!((evaluate_volume_keyframes_gain(&unsorted_vol, f64::NAN) - 1.0).abs() < 1e-6);

    let partial_nan_vol = vec![
        AudioVolumeKeyframe::linear(0, -6.0),
        AudioVolumeKeyframe::linear(1_000, f64::NAN),
        AudioVolumeKeyframe::linear(2_000, 0.0),
    ];
    assert!(
        (evaluate_volume_keyframes_db(&partial_nan_vol, 1.0) - (-3.0)).abs() < 1e-6,
        "NaN volume keyframe should be excluded from interpolation"
    );

    let extreme_vol = vec![
        AudioVolumeKeyframe::linear(0, 10_000.0),
        AudioVolumeKeyframe::linear(1_000, f64::INFINITY),
        AudioVolumeKeyframe::linear(2_000, -10_000.0),
        AudioVolumeKeyframe::linear(3_000, f64::NEG_INFINITY),
    ];
    let g_hi = evaluate_volume_keyframes_gain(&extreme_vol, 0.0);
    let max_linear = 10_f64.powf(MAX_VOLUME_KEYFRAME_DB / 20.0);
    assert!(
        g_hi.is_finite() && (g_hi - max_linear).abs() < 1e-6,
        "extreme +gain_db must clamp to +24 dB ({max_linear:.6}), got {g_hi}"
    );
    assert!(
        (evaluate_volume_keyframes_db(&extreme_vol, 1.0) - MAX_VOLUME_KEYFRAME_DB).abs() < 1e-6
    );
    assert!(
        (evaluate_volume_keyframes_db(&extreme_vol, 2.0) - MIN_VOLUME_KEYFRAME_DB).abs() < 1e-6
    );
    assert!(
        (evaluate_volume_keyframes_db(&extreme_vol, 3.0) - MIN_VOLUME_KEYFRAME_DB).abs() < 1e-6
    );
    assert_eq!(evaluate_volume_keyframes_gain(&extreme_vol, 3.0), 0.0);

    let all_nan_vol = vec![
        AudioVolumeKeyframe::linear(0, f64::NAN),
        AudioVolumeKeyframe::linear(1_000, f64::NAN),
    ];
    assert_eq!(evaluate_volume_keyframes_db(&all_nan_vol, 0.5), 0.0);
    assert_eq!(evaluate_volume_keyframes_gain(&all_nan_vol, 0.5), 1.0);

    let unsorted_pan = vec![
        AudioPanKeyframe::linear(2_000, 1.0),
        AudioPanKeyframe::linear(0, -1.0),
        AudioPanKeyframe::linear(1_000, f32::NAN),
    ];
    assert!((evaluate_pan_keyframes(&unsorted_pan, 1.0) - 0.0).abs() < 1e-6);
    assert!((evaluate_pan_keyframes(&unsorted_pan, f64::NEG_INFINITY) - (-1.0)).abs() < 1e-6);
    assert!((evaluate_pan_keyframes(&unsorted_pan, f64::INFINITY) - 1.0).abs() < 1e-6);
    assert_eq!(evaluate_pan_keyframes(&unsorted_pan, f64::NAN), 0.0);

    let all_nan_pan = vec![AudioPanKeyframe::linear(0, f32::NAN)];
    assert_eq!(evaluate_pan_keyframes(&all_nan_pan, 0.0), 0.0);

    let (pl, pr) = constant_power_pan_gains(f64::NAN);
    assert!(pl.is_finite() && (0.0..=1.0).contains(&pl));
    assert!(pr.is_finite() && (0.0..=1.0).contains(&pr));
    let fi = equal_power_fade_in(f64::NAN);
    let fo = equal_power_fade_out(f64::NAN);
    assert!(fi.is_finite() && (0.0..=1.0).contains(&fi));
    assert!(fo.is_finite() && (0.0..=1.0).contains(&fo));
}

#[test]
fn s3_realtime_dsp_and_pitch_shifter_resist_nan_inf_low_sr_and_preserve_real_math() {
    let ceiling = 10_f64.powf(BRICKWALL_LIMITER_CEILING_DB / 20.0);

    // 1. clamp_brickwall_stereo with non-finite samples
    for (l, r) in [
        (f64::INFINITY, 0.0),
        (f64::NEG_INFINITY, 0.5),
        (f64::NAN, 0.5),
        (0.25, f64::NAN),
    ] {
        let (ol, or) = clamp_brickwall_stereo(l, r);
        assert!(
            ol.is_finite() && or.is_finite(),
            "clamp_brickwall_stereo leaked non-finite for ({l}, {r}) -> ({ol}, {or})"
        );
        assert!(ol.abs() <= ceiling + 1e-12 && or.abs() <= ceiling + 1e-12);
    }

    // 2. Full ClipAudioDspProcessor poisoning recovery across all reverb presets
    for preset in ["room", "hall", "plate", "ambient"] {
        let spec = ClipAudioDspSpec {
            noise_reduction: AudioNoiseReductionSpec {
                enabled: true,
                strength: 0.7,
                floor_db: -42.0,
            },
            eq: AudioEqSpec {
                enabled: true,
                low_cut_hz: Some(120.0),
                low_gain_db: 2.0,
                mid_gain_db: -1.5,
                high_gain_db: 3.0,
            },
            compressor: AudioCompressorSpec {
                enabled: true,
                threshold_db: -16.0,
                ratio: 4.0,
                attack_ms: 5.0,
                release_ms: 80.0,
                makeup_gain_db: 6.0,
            },
            echo: AudioEchoSpec {
                enabled: true,
                delay_ms: 50.0,
                feedback: 0.45,
                wet_mix: 0.3,
                ping_pong: true,
            },
            reverb: AudioReverbSpec {
                enabled: true,
                preset: preset.to_string(),
                wet_mix: 0.35,
                decay_sec: 1.0,
                damping: 0.4,
                pre_delay_ms: 10.0,
            },
            ..ClipAudioDspSpec::default()
        };

        let mut proc = ClipAudioDspProcessor::new(&spec, 48_000);
        let mut tail_l = Vec::new();
        for frame in 0..8_000_usize {
            let t = frame as f64 / 48_000.0;
            let (in_l, in_r) = match frame {
                100 => (f64::NAN, 0.3),
                101 => (f64::INFINITY, f64::NEG_INFINITY),
                102 => (0.2, f64::NAN),
                _ => {
                    let s = 0.4 * (2.0 * PI * 440.0 * t).sin();
                    (s, s)
                }
            };
            let (ol, or) = proc.process_stereo_frame(in_l, in_r);
            assert!(
                ol.is_finite() && or.is_finite(),
                "preset {preset} frame {frame} leaked non-finite ({ol}, {or})"
            );
            if frame >= 4_000 {
                tail_l.push(ol);
            }
        }
        assert!(
            rms_db(&tail_l) > -40.0,
            "preset {preset}: clean signal after NaN/Inf injection should remain audible (got {:.2} dB)",
            rms_db(&tail_l)
        );
    }

    // 3. Extreme / unvalidated / huge delay & low/zero sample rate safety (must never panic or OOM)
    let wild_spec = ClipAudioDspSpec {
        noise_reduction: AudioNoiseReductionSpec {
            enabled: true,
            strength: f64::INFINITY,
            floor_db: f64::INFINITY,
        },
        eq: AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(f64::NAN),
            low_gain_db: f64::INFINITY,
            mid_gain_db: f64::NEG_INFINITY,
            high_gain_db: f64::NAN,
        },
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: f64::NAN,
            ratio: f64::NAN,
            attack_ms: f64::NEG_INFINITY,
            release_ms: 0.0,
            makeup_gain_db: f64::INFINITY,
        },
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: 1_000_000.0,
            feedback: f32::INFINITY,
            wet_mix: f32::INFINITY,
            ping_pong: true,
        },
        reverb: AudioReverbSpec {
            enabled: true,
            preset: "hall".to_string(),
            wet_mix: 0.4,
            decay_sec: f32::NAN,
            damping: f32::INFINITY,
            pre_delay_ms: 1_000_000.0,
        },
        ..ClipAudioDspSpec::default()
    };
    for sr in [0_u32, 32, 1_000, 48_000] {
        let mut proc = ClipAudioDspProcessor::new(&wild_spec, sr);
        assert!(
            proc.has_spatial_dsp(),
            "wild_spec @ sr={sr} must actually construct echo/reverb DSP states"
        );
        for _ in 0..64 {
            let (ol, or) = proc.process_stereo_frame(0.5, -0.5);
            assert!(
                ol.is_finite() && or.is_finite(),
                "wild_spec @ sr={sr} returned ({ol}, {or})"
            );
        }
    }

    // 4. pitch_shift_stereo_pcm: low/zero SR with POSITIVE shift + NaN/Inf injection recovery
    let sr = 48_000_u32;
    let total_frames = 12_000_usize;
    let mut poisoned_pcm = Vec::with_capacity(total_frames * 2);
    for frame in 0..total_frames {
        let t = frame as f64 / f64::from(sr);
        let s = (0.4 * (2.0 * PI * 440.0 * t).sin()) as f32;
        if frame == 2_000 {
            poisoned_pcm.push(f32::NAN);
            poisoned_pcm.push(f32::INFINITY);
        } else if frame == 2_001 {
            poisoned_pcm.push(f32::NEG_INFINITY);
            poisoned_pcm.push(f32::NAN);
        } else {
            poisoned_pcm.push(s);
            poisoned_pcm.push(s);
        }
    }
    for st in [7.0_f32, -5.0_f32] {
        let shifted = pitch_shift_stereo_pcm(&poisoned_pcm, sr, st);
        assert_eq!(shifted.len(), poisoned_pcm.len());
        assert!(
            shifted.iter().all(|s| s.is_finite()),
            "pitch shift {st} st leaked non-finite"
        );
        let tail_samples: Vec<f64> = shifted[12_000..].iter().map(|&v| f64::from(v)).collect();
        assert!(
            rms_db(&tail_samples) > -30.0,
            "pitch shift {st} st tail should remain audible after NaN/Inf injection"
        );
    }

    let tiny_pcm: Vec<f32> = (0..512)
        .flat_map(|i| {
            let s = (0.3 * (i as f64 * 0.1).sin()) as f32;
            [s, s]
        })
        .collect();
    for low_sr in [0_u32, 32, 1_000] {
        for pos_st in [5.0_f32, 12.0_f32] {
            let out = pitch_shift_stereo_pcm(&tiny_pcm, low_sr, pos_st);
            assert_eq!(out.len(), tiny_pcm.len());
            assert!(
                out.iter().all(|s| s.is_finite()),
                "low_sr={low_sr}, st={pos_st} leaked non-finite"
            );
        }
    }

    // 5. Real quantitative DSP transformation checks on clean signals
    // 5a. HPF @ 180 Hz attenuates 50 Hz sine by >= 12 dB
    let hpf_spec = ClipAudioDspSpec {
        eq: AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(180.0),
            ..AudioEqSpec::default()
        },
        ..ClipAudioDspSpec::default()
    };
    let mut hpf_proc = ClipAudioDspProcessor::new(&hpf_spec, sr);
    let mut dry_50 = Vec::new();
    let mut wet_50 = Vec::new();
    for frame in 0..9_600_usize {
        let t = frame as f64 / f64::from(sr);
        let s = 0.5 * (2.0 * PI * 50.0 * t).sin();
        let (ol, _) = hpf_proc.process_stereo_frame(s, s);
        if frame >= 4_800 {
            dry_50.push(s);
            wet_50.push(ol);
        }
    }
    assert!(
        rms_db(&wet_50) <= rms_db(&dry_50) - 12.0,
        "HPF @ 180 Hz should attenuate 50 Hz by >=12 dB (dry={:.2}, wet={:.2})",
        rms_db(&dry_50),
        rms_db(&wet_50)
    );

    // 5b. Compressor + brickwall limiter clamps hot signal <= -0.5 dBFS
    let lim_spec = ClipAudioDspSpec {
        compressor: AudioCompressorSpec {
            enabled: true,
            threshold_db: -12.0,
            ratio: 8.0,
            attack_ms: 1.0,
            release_ms: 50.0,
            makeup_gain_db: 18.0,
        },
        ..ClipAudioDspSpec::default()
    };
    let mut lim_proc = ClipAudioDspProcessor::new(&lim_spec, sr);
    let mut max_peak = 0.0_f64;
    for frame in 0..4_800_usize {
        let t = frame as f64 / f64::from(sr);
        let s = 1.5 * (2.0 * PI * 1_000.0 * t).sin();
        let (ol, or) = lim_proc.process_stereo_frame(s, s);
        max_peak = max_peak.max(ol.abs()).max(or.abs());
    }
    assert!(
        max_peak <= ceiling + 1e-9,
        "brickwall limiter exceeded -0.5 dBFS: {max_peak}"
    );

    // 5c. Ping-pong echo bounces L impulse -> R at ~100 ms -> L at ~200 ms
    let echo_spec = ClipAudioDspSpec {
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: 100.0,
            feedback: 0.5,
            wet_mix: 0.5,
            ping_pong: true,
        },
        ..ClipAudioDspSpec::default()
    };
    let mut echo_proc = ClipAudioDspProcessor::new(&echo_spec, sr);
    let mut tap1_l = 0.0_f64;
    let mut tap1_r = 0.0_f64;
    let mut tap2_l = 0.0_f64;
    let mut tap2_r = 0.0_f64;
    for frame in 0..12_000_usize {
        let in_l = if frame == 0 { 1.0 } else { 0.0 };
        let (ol, or) = echo_proc.process_stereo_frame(in_l, 0.0);
        if (4_560..=5_280).contains(&frame) {
            tap1_l = tap1_l.max(ol.abs());
            tap1_r = tap1_r.max(or.abs());
        } else if (9_360..=10_080).contains(&frame) {
            tap2_l = tap2_l.max(ol.abs());
            tap2_r = tap2_r.max(or.abs());
        }
    }
    assert!(
        tap1_r > tap1_l * 5.0 && tap1_r > 0.1,
        "ping-pong 1st tap should hit R (L={tap1_l}, R={tap1_r})"
    );
    assert!(
        tap2_l > tap2_r * 5.0 && tap2_l > 0.05,
        "ping-pong 2nd tap should bounce to L (L={tap2_l}, R={tap2_r})"
    );

    // 5d. Reverb creates measurable tail >= 20 dB above dry silence after burst
    let rev_spec = ClipAudioDspSpec {
        reverb: AudioReverbSpec {
            enabled: true,
            preset: "hall".to_string(),
            wet_mix: 0.5,
            decay_sec: 1.5,
            damping: 0.35,
            pre_delay_ms: 15.0,
        },
        ..ClipAudioDspSpec::default()
    };
    let mut rev_proc = ClipAudioDspProcessor::new(&rev_spec, sr);
    let mut rev_tail = Vec::new();
    for frame in 0..24_000_usize {
        let t = frame as f64 / f64::from(sr);
        let s = if frame < 2_400 {
            0.5 * (2.0 * PI * 660.0 * t).sin()
        } else {
            0.0
        };
        let (ol, _) = rev_proc.process_stereo_frame(s, s);
        if (7_200..=21_600).contains(&frame) {
            rev_tail.push(ol);
        }
    }
    assert!(
        rms_db(&rev_tail) >= -100.0 + 20.0,
        "hall reverb tail should exceed dry floor by >=20 dB (got {:.2} dB)",
        rms_db(&rev_tail)
    );

    // 5e. Clean pitch shift +7 semitones preserves duration and raises dominant frequency
    let clean_pcm: Vec<f32> = (0..total_frames)
        .flat_map(|i| {
            let t = i as f64 / f64::from(sr);
            let s = (0.4 * (2.0 * PI * 440.0 * t).sin()) as f32;
            [s, s]
        })
        .collect();
    let shifted_up = pitch_shift_stereo_pcm(&clean_pcm, sr, 7.0);
    assert_eq!(shifted_up.len(), clean_pcm.len());
    let expected_hz = 440.0 * 2.0_f64.powf(7.0 / 12.0);
    let measured_hz = estimate_dominant_freq_hz(&shifted_up, sr);
    assert!(
        (measured_hz - expected_hz).abs() <= 25.0,
        "expected +7 st pitch shift near {expected_hz:.1} Hz, got {measured_hz:.1} Hz"
    );
}

#[test]
fn s4_ffmpeg_adapter_guardrails_filter_compatibility_atempo_precision_and_presets() {
    let processor = FfmpegAudioProcessor;

    // 1. Direct FfmpegAudioProcessor::analyze_audio rejects invalid windows BEFORE invoking FFmpeg
    let tmp = TempAudioQaDir::new("ffmpeg_qa");
    let stereo_wav = tmp.path("stereo_48k.wav");
    let mono_wav = tmp.path("mono_48k.wav");
    let hum_wav = tmp.path("hum_50hz_plus_voice.wav");
    let sr8k_wav = tmp.path("tone_8k.wav");

    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        return;
    }

    generate_wav(
        &stereo_wav,
        "sine=frequency=440:sample_rate=48000:duration=0.4",
        48_000,
        true,
    );
    generate_wav(
        &mono_wav,
        "sine=frequency=440:sample_rate=48000:duration=0.4",
        48_000,
        false,
    );
    generate_wav(
        &sr8k_wav,
        "sine=frequency=440:sample_rate=8000:duration=1.2",
        8_000,
        true,
    );
    generate_filter_complex_wav(
        &hum_wav,
        "sine=frequency=50:sample_rate=48000:duration=0.8,volume=0.35[hum];\
         sine=frequency=1200:sample_rate=48000:duration=0.8,volume=0.25[voice];\
         [hum][voice]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo[out]",
        48_000,
        0.8,
    );

    let invalid_windows = [
        AudioAnalysisWindow {
            start_sec: Some(f64::NAN),
            end_sec: Some(f64::INFINITY),
        },
        AudioAnalysisWindow {
            start_sec: Some(-1.0),
            end_sec: Some(0.2),
        },
        AudioAnalysisWindow {
            start_sec: None,
            end_sec: Some(0.0),
        },
        AudioAnalysisWindow {
            start_sec: Some(1.0),
            end_sec: Some(1.0),
        },
        AudioAnalysisWindow {
            start_sec: Some(1.5),
            end_sec: Some(0.5),
        },
    ];
    for win in invalid_windows {
        let err = processor
            .analyze_audio(stereo_wav.to_str().unwrap(), Some(win))
            .expect_err("invalid analysis window must fail before FFmpeg invocation");
        assert!(
            matches!(err, AudioDspError::InvalidConfig(_)),
            "expected InvalidConfig for {win:?}, got {err:?}"
        );
    }

    // 2. Direct FfmpegAudioProcessor::process_audio rejects invalid sample rates
    let out_bad_sr = tmp.path("bad_sr.wav");
    for bad_sr in [0_u32, 7_999, 192_001] {
        let req = AudioProcessRequest {
            input_path: stereo_wav.to_string_lossy().to_string(),
            output_path: out_bad_sr.to_string_lossy().to_string(),
            filter_chain: None,
            sample_rate_hz: bad_sr,
        };
        assert!(
            matches!(
                processor.process_audio(&req),
                Err(AudioDspError::InvalidConfig(_))
            ),
            "process_audio must reject sample_rate_hz={bad_sr}"
        );
    }

    // 3. Preset JSON round-trip with missing & extra fields
    let presets = builtin_audio_dsp_presets();
    assert_eq!(presets.len(), 6);
    for preset in &presets {
        let json = serde_json::to_string(preset).expect("preset must serialize");
        let back: AudioDspPreset = serde_json::from_str(&json).expect("preset must deserialize");
        assert_eq!(back, *preset);
    }
    let partial_json =
        r#"{"enabled": true, "unknown_future_field": 123, "eq": {"enabled": false}}"#;
    let parsed: AudioDspChain =
        serde_json::from_str(partial_json).expect("backward-compat deserialize");
    assert!(parsed.validate().is_ok());

    // 4. All 6 built-in presets run cleanly in real FFmpeg on BOTH stereo and mono inputs
    let flows = AudioDspFlows::new(&processor);
    for preset in &presets {
        let plan = build_ffmpeg_audio_filter_chain(&preset.chain).expect("preset plan");
        let fc = plan
            .filter_chain
            .as_deref()
            .expect("preset must have filters");
        assert_filter_plan_syntax_safe(fc, preset.slug.as_str());

        for (tag, src) in [("stereo", &stereo_wav), ("mono", &mono_wav)] {
            let out = tmp.path(&format!("{}_{tag}.wav", preset.slug));
            let outcome = flows
                .apply_preset(src.to_str().unwrap(), out.to_str().unwrap(), preset.id)
                .unwrap_or_else(|e| panic!("preset {} ({tag}) failed: {e}", preset.slug));
            assert!(outcome.metrics.rms_db.is_finite());
            assert!(outcome.metrics.peak_db.is_finite());
            assert!(outcome.metrics.duration_sec.is_finite() && outcome.metrics.duration_sec > 0.1);
            assert!(
                outcome
                    .metrics
                    .spectrum_bands
                    .iter()
                    .all(|b| b.energy_db.is_finite()),
                "preset {} ({tag}) produced non-finite spectrum band",
                preset.slug
            );
        }
    }

    // 5. Real VoiceClarity 50 Hz hum reduction + limiter ceiling + hard pan check
    let hum_base = flows
        .analyze_spectrum(hum_wav.to_str().unwrap(), None, None)
        .expect("hum base");
    let base_sub = hum_base.analysis.band_energy_db("Sub").expect("Sub band");
    let voice_out = tmp.path("hum_voice_clarity.wav");
    let voice_res = flows
        .apply_preset(
            hum_wav.to_str().unwrap(),
            voice_out.to_str().unwrap(),
            AudioDspPresetId::VoiceClarity,
        )
        .expect("VoiceClarity on hum wav");
    let after_sub = voice_res.metrics.band_energy_db("Sub").expect("Sub band");
    assert!(
        after_sub <= base_sub - 8.0,
        "VoiceClarity should cut 50 Hz hum (Sub) by >=8 dB (base={base_sub:.2}, after={after_sub:.2})"
    );
    assert!(
        voice_res.metrics.peak_db <= -0.5,
        "VoiceClarity (-1.0 dB limiter) peak must stay <= -0.5 dBFS (got {:.2})",
        voice_res.metrics.peak_db
    );

    let pan_chain = AudioDspChain {
        pan_automation: AutomationCurve::new(vec![AutomationPoint {
            time_ms: 0,
            value: 0.8,
        }]),
        ..AudioDspChain::default()
    };
    let pan_out = tmp.path("pan_right.wav");
    let pan_res = flows
        .apply_chain(
            stereo_wav.to_str().unwrap(),
            pan_out.to_str().unwrap(),
            &pan_chain,
        )
        .expect("single-point pan");
    let l_rms = pan_res.metrics.left_rms_db.expect("left rms");
    let r_rms = pan_res.metrics.right_rms_db.expect("right rms");
    assert!(
        r_rms >= l_rms + 12.0,
        "pan +0.8 should shift R >= L + 12 dB (L={l_rms:.2}, R={r_rms:.2})"
    );

    // 6. Boundary filter plans execute cleanly in real FFmpeg
    let mut extreme_8k = AudioDspChain {
        sample_rate_hz: 8_000,
        ..AudioDspChain::default()
    };
    extreme_8k.eq.enabled = true;
    *extreme_8k.eq.high_pass_mut() = EqBand::high_pass(3_800.0, 18.0, true);
    *extreme_8k.eq.peak_high_mid_mut() = EqBand::peak(3_000.0, -6.0, 2.0, true);
    *extreme_8k.eq.high_shelf_mut() = EqBand::high_shelf(3_800.0, 24.0, 0.1, true);
    extreme_8k.pitch_time.enabled = true;
    extreme_8k.pitch_time.pitch_semitones = -12.0;
    extreme_8k.pitch_time.time_stretch = 2.0;
    extreme_8k.dynamics.noise_gate.enabled = true;
    extreme_8k.dynamics.noise_gate.range_db = -90.0;
    extreme_8k.dynamics.limiter.enabled = true;
    extreme_8k.dynamics.limiter.ceiling_db = -24.0;
    let plan_8k = build_ffmpeg_audio_filter_chain(&extreme_8k).expect("8k extreme plan");
    assert_filter_plan_syntax_safe(plan_8k.filter_chain.as_deref().unwrap(), "extreme_8k");
    let out_8k = tmp.path("extreme_8k.wav");
    let res_8k = flows
        .apply_chain(
            sr8k_wav.to_str().unwrap(),
            out_8k.to_str().unwrap(),
            &extreme_8k,
        )
        .expect("extreme 8k FFmpeg run");
    assert!(res_8k.metrics.rms_db.is_finite());

    let mut extreme_192k = AudioDspChain {
        sample_rate_hz: 192_000,
        ..AudioDspChain::default()
    };
    extreme_192k.pitch_time.enabled = true;
    extreme_192k.pitch_time.pitch_semitones = 12.0;
    extreme_192k.pitch_time.time_stretch = 0.5;
    extreme_192k.spatial.reverb.enabled = true;
    extreme_192k.spatial.reverb.room_size = 1.0;
    extreme_192k.spatial.reverb.decay_sec = 4.0;
    extreme_192k.spatial.reverb.damping = 0.0;
    extreme_192k.spatial.reverb.wet_mix = 0.6;
    extreme_192k.spatial.delay.enabled = true;
    extreme_192k.spatial.delay.delay_ms = 2_000.0;
    extreme_192k.spatial.delay.feedback = 0.9;
    extreme_192k.spatial.delay.wet_mix = 0.5;
    extreme_192k.volume_automation = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -12.0,
        },
        AutomationPoint {
            time_ms: 200,
            value: 0.0,
        },
        AutomationPoint {
            time_ms: 400,
            value: -6.0,
        },
    ]);
    extreme_192k.pan_automation = AutomationCurve::new(vec![
        AutomationPoint {
            time_ms: 0,
            value: -1.0,
        },
        AutomationPoint {
            time_ms: 400,
            value: 1.0,
        },
    ]);
    let plan_192k = build_ffmpeg_audio_filter_chain(&extreme_192k).expect("192k extreme plan");
    assert_filter_plan_syntax_safe(plan_192k.filter_chain.as_deref().unwrap(), "extreme_192k");
    let out_192k = tmp.path("extreme_192k.wav");
    let res_192k = flows
        .apply_chain(
            stereo_wav.to_str().unwrap(),
            out_192k.to_str().unwrap(),
            &extreme_192k,
        )
        .expect("extreme 192k FFmpeg run");
    assert!(res_192k.metrics.rms_db.is_finite());

    // 7. Rounded asetrate effective-rate compensation accuracy at 8 kHz with non-power-of-2 pitch (-1 st)
    let mut rounded_pitch = AudioDspChain {
        sample_rate_hz: 8_000,
        ..AudioDspChain::default()
    };
    *rounded_pitch.eq.peak_high_mid_mut() = EqBand::peak(3_000.0, 0.0, 1.0, false);
    *rounded_pitch.eq.high_shelf_mut() = EqBand::high_shelf(3_500.0, 0.0, 0.707, false);
    rounded_pitch.pitch_time.enabled = true;
    rounded_pitch.pitch_time.pitch_semitones = -1.0;
    rounded_pitch.pitch_time.time_stretch = 1.0;
    let rounded_plan = build_ffmpeg_audio_filter_chain(&rounded_pitch).expect("rounded pitch plan");
    let rounded_fc = rounded_plan.filter_chain.as_deref().unwrap();
    assert_filter_plan_syntax_safe(rounded_fc, "rounded_pitch_8k");
    let expected_shifted = (8_000.0 * 2.0_f64.powf(-1.0 / 12.0)).round();
    let expected_atempo = 1.0 / (expected_shifted / 8_000.0);
    let actual_atempo: f64 = rounded_plan
        .filters
        .iter()
        .find_map(|f| f.strip_prefix("atempo="))
        .expect("atempo filter must exist")
        .parse()
        .expect("atempo must parse as f64");
    assert!(
        (actual_atempo - expected_atempo).abs() < 1e-5,
        "atempo should compensate rounded shifted rate (expected {expected_atempo:.6}, got {actual_atempo:.6})"
    );
    let out_rounded = tmp.path("rounded_8k.wav");
    let res_rounded = flows
        .apply_chain(
            sr8k_wav.to_str().unwrap(),
            out_rounded.to_str().unwrap(),
            &rounded_pitch,
        )
        .expect("rounded 8k FFmpeg run");
    assert!(
        (res_rounded.metrics.duration_sec - 1.2).abs() <= 0.08,
        "duration after rounded pitch shift should stay within ±0.08s of 1.2s (got {:.3}s)",
        res_rounded.metrics.duration_sec
    );
}
