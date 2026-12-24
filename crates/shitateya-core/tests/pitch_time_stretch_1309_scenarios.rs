use std::f64::consts::PI;

use shitateya_core::features::audio_dsp::domain::{
    process_pitch_time_stretch, validate_pitch_time_budget, AudioDspError, PitchTimeAlgorithm,
    PitchTimeStretchConfig, MAX_PITCH_TIME_INPUT_SAMPLES, MAX_PITCH_TIME_OUTPUT_SAMPLES,
};

const SR: u32 = 48_000;
const NEG_ZERO_BITS: u32 = (-0.0_f32).to_bits();

fn synth_tones(
    frames: usize,
    sample_rate: u32,
    tones: &[(f64, f64)], // (freq_hz, amp)
) -> Vec<f32> {
    let sr = f64::from(sample_rate);
    (0..frames)
        .map(|n| {
            let t = n as f64 / sr;
            let v: f64 = tones
                .iter()
                .map(|&(f, a)| a * (2.0 * PI * f * t).sin())
                .sum();
            v as f32
        })
        .collect()
}

fn to_stereo(mono: &[f32], left_gain: f32, right_gain: f32) -> Vec<f32> {
    let mut out = Vec::with_capacity(mono.len() * 2);
    for &s in mono {
        out.push(s * left_gain);
        out.push(s * right_gain);
    }
    out
}

fn deinterleave_channel(samples: &[f32], channels: usize, ch: usize) -> Vec<f64> {
    samples
        .iter()
        .skip(ch)
        .step_by(channels)
        .map(|&s| f64::from(s))
        .collect()
}

fn rms(samples: &[f64]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples.iter().map(|&x| x * x).sum();
    (sum_sq / samples.len() as f64).sqrt()
}

fn rms_db_diff(out_samples: &[f64], in_samples: &[f64]) -> f64 {
    let o = rms(out_samples);
    let i = rms(in_samples);
    20.0 * (o.max(1e-12) / i.max(1e-12)).log10()
}

fn max_abs(samples: &[f32]) -> f64 {
    samples
        .iter()
        .fold(0.0_f64, |acc, &s| acc.max(f64::from(s).abs()))
}

fn assert_finite_no_neg_zero(samples: &[f32], label: &str) {
    for (idx, &s) in samples.iter().enumerate() {
        assert!(s.is_finite(), "{label}: non-finite sample at {idx}: {s}");
        assert_ne!(
            s.to_bits(),
            NEG_ZERO_BITS,
            "{label}: found -0.0 at index {idx}"
        );
    }
}

fn cents_error(measured_hz: f64, target_hz: f64) -> f64 {
    1200.0 * (measured_hz / target_hz).log2()
}

/// Evaluates Hann-windowed DFT magnitude at an arbitrary frequency `freq_hz` on a slice.
fn dft_mag_at(signal: &[f64], sample_rate: u32, freq_hz: f64) -> f64 {
    let n = signal.len();
    if n == 0 {
        return 0.0;
    }
    let omega = 2.0 * PI * freq_hz / f64::from(sample_rate);
    let mut re = 0.0_f64;
    let mut im = 0.0_f64;
    let mut win_sum = 0.0_f64;
    for (i, &x) in signal.iter().enumerate() {
        let w = 0.5 * (1.0 - (2.0 * PI * i as f64 / n as f64).cos());
        let v = x * w;
        let angle = omega * i as f64;
        re += v * angle.cos();
        im -= v * angle.sin();
        win_sum += w;
    }
    2.0 * re.hypot(im) / win_sum.max(1e-12)
}

/// Estimates peak frequency within `[center_hz - half_span_hz, center_hz + half_span_hz]`
/// using coarse scan + golden-section refinement on Hann-windowed continuous DFT.
fn estimate_peak_freq_near(
    signal: &[f64],
    sample_rate: u32,
    center_hz: f64,
    half_span_hz: f64,
) -> (f64, f64) {
    let lo = (center_hz - half_span_hz).max(1.0);
    let hi = (center_hz + half_span_hz).min(f64::from(sample_rate) * 0.499);
    let steps = 80usize;
    let step_hz = (hi - lo) / steps as f64;

    let mut best_f = lo;
    let mut best_m = -1.0_f64;
    for k in 0..=steps {
        let f = lo + k as f64 * step_hz;
        let m = dft_mag_at(signal, sample_rate, f);
        if m > best_m {
            best_m = m;
            best_f = f;
        }
    }

    // Refine with ternary / parabolic-style narrowing down to < 0.01 Hz.
    let mut a = (best_f - step_hz).max(lo);
    let mut b = (best_f + step_hz).min(hi);
    for _ in 0..24 {
        let m1 = a + (b - a) / 3.0;
        let m2 = b - (b - a) / 3.0;
        let v1 = dft_mag_at(signal, sample_rate, m1);
        let v2 = dft_mag_at(signal, sample_rate, m2);
        if v1 < v2 {
            a = m1;
        } else {
            b = m2;
        }
    }
    let f = 0.5 * (a + b);
    (f, dft_mag_at(signal, sample_rate, f))
}

fn interior_slice(samples: &[f64]) -> &[f64] {
    let n = samples.len();
    let skip = (n / 8).min(8_192);
    if n > skip * 2 + 1024 {
        &samples[skip..n - skip]
    } else {
        samples
    }
}

fn pearson_corr(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let mean_a = a.iter().take(n).sum::<f64>() / n as f64;
    let mean_b = b.iter().take(n).sum::<f64>() / n as f64;
    let mut num = 0.0_f64;
    let mut da2 = 0.0_f64;
    let mut db2 = 0.0_f64;
    for (&x, &y) in a.iter().zip(b.iter()).take(n) {
        let dx = x - mean_a;
        let dy = y - mean_b;
        num += dx * dy;
        da2 += dx * dx;
        db2 += dy * dy;
    }
    let den = (da2 * db2).sqrt();
    if den <= 1e-18 {
        0.0
    } else {
        num / den
    }
}

fn snr_db(reference: &[f32], actual: &[f32]) -> f64 {
    let sig: f64 = reference
        .iter()
        .map(|&s| {
            let v = f64::from(s);
            v * v
        })
        .sum();
    let err: f64 = reference
        .iter()
        .zip(actual.iter())
        .map(|(&r, &a)| {
            let d = f64::from(r) - f64::from(a);
            d * d
        })
        .sum();
    if err == 0.0 {
        return f64::INFINITY;
    }
    10.0 * (sig / err).log10()
}

fn crest_factor(samples: &[f64]) -> f64 {
    let peak = samples.iter().fold(0.0_f64, |acc, &x| acc.max(x.abs()));
    peak / rms(samples).max(1e-12)
}

#[test]
fn s1_pitch_independent_time_stretch() {
    let frames = SR as usize; // 1.0 s
    let tones = [(440.0, 0.35), (880.0, 0.20), (1320.0, 0.12)];
    let input = synth_tones(frames, SR, &tones);
    let in_f64 = deinterleave_channel(&input, 1, 0);
    let in_peak = max_abs(&input);
    assert!(in_peak <= 0.7, "test input peak must be <= 0.7: {in_peak}");

    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        for ratio in [0.75_f64, 1.5_f64] {
            let cfg = PitchTimeStretchConfig {
                algorithm: algo,
                time_stretch_ratio: ratio,
                pitch_shift_semitones: 0.0,
                ..Default::default()
            };
            let res = process_pitch_time_stretch(&input, SR, 1, &cfg).expect("S1 should succeed");
            let label = format!("S1 {algo:?} ratio={ratio}");
            assert_finite_no_neg_zero(&res.samples, &label);

            let target_frames = (frames as f64 * ratio).round() as usize;
            let len_err_pct = (res.samples.len() as f64 - target_frames as f64).abs()
                / target_frames as f64
                * 100.0;
            let out_f64 = deinterleave_channel(&res.samples, 1, 0);
            let out_int = interior_slice(&out_f64);
            let in_int = interior_slice(&in_f64);
            let rms_diff = rms_db_diff(out_int, in_int);
            let out_peak = max_abs(&res.samples);

            println!(
                "[{label}] frames={} (target={}, err={len_err_pct:.4}%), rms_diff={rms_diff:+.2} dB, peak={out_peak:.3}",
                res.samples.len(),
                target_frames
            );
            assert!(
                len_err_pct <= 1.0,
                "{label}: length error {len_err_pct:.4}% > 1.0%"
            );
            assert!(
                rms_diff.abs() <= 3.0,
                "{label}: rms diff {rms_diff:.2} dB out of ±3.0 dB"
            );
            assert!(out_peak <= 1.0, "{label}: output clipped peak={out_peak}");

            for &(target_hz, _) in &tones {
                let (est_hz, out_mag) = estimate_peak_freq_near(out_int, SR, target_hz, 30.0);
                let in_mag = dft_mag_at(in_int, SR, target_hz);
                let c_err = cents_error(est_hz, target_hz);
                let mag_db = 20.0 * (out_mag.max(1e-12) / in_mag.max(1e-12)).log10();
                println!(
                    "  harmonic {target_hz:.1} Hz -> est={est_hz:.2} Hz ({c_err:+.2} cents), amp_diff={mag_db:+.2} dB"
                );
                assert!(
                    c_err.abs() <= 5.0,
                    "{label}: {target_hz} Hz drifted {c_err:.2} cents"
                );
                assert!(
                    mag_db >= -6.0,
                    "{label}: {target_hz} Hz attenuated {mag_db:.2} dB < -6.0 dB"
                );
            }
        }
    }
}

#[test]
fn s2_duration_independent_pitch_shift() {
    let frames = SR as usize; // 1.0 s
    let tones = [(440.0, 0.40), (880.0, 0.22)];
    let input = synth_tones(frames, SR, &tones);
    let in_f64 = deinterleave_channel(&input, 1, 0);
    let in_int = interior_slice(&in_f64);
    assert!(max_abs(&input) <= 0.7);

    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        for semitones in [4.0_f64, -5.0_f64, 12.0_f64] {
            let cfg = PitchTimeStretchConfig {
                algorithm: algo,
                time_stretch_ratio: 1.0,
                pitch_shift_semitones: semitones,
                ..Default::default()
            };
            let res = process_pitch_time_stretch(&input, SR, 1, &cfg).expect("S2 should succeed");
            let label = format!("S2 {algo:?} st={semitones:+.1}");
            assert_finite_no_neg_zero(&res.samples, &label);
            assert_eq!(
                res.samples.len(),
                frames,
                "{label}: output frame count must strictly match input"
            );

            let factor = 2.0_f64.powf(semitones / 12.0);
            let out_f64 = deinterleave_channel(&res.samples, 1, 0);
            let out_int = interior_slice(&out_f64);
            let rms_diff = rms_db_diff(out_int, in_int);
            let out_peak = max_abs(&res.samples);

            let target_f0 = 440.0 * factor;
            let (est_f0, target_mag) =
                estimate_peak_freq_near(out_int, SR, target_f0, (target_f0 * 0.08).max(25.0));
            let c_err_f0 = cents_error(est_f0, target_f0);
            let orig_mag = dft_mag_at(out_int, SR, 440.0);
            let residue_db = 20.0 * (orig_mag.max(1e-12) / target_mag.max(1e-12)).log10();

            let target_f1 = 880.0 * factor;
            let (est_f1, _) =
                estimate_peak_freq_near(out_int, SR, target_f1, (target_f1 * 0.06).max(30.0));
            let c_err_f1 = cents_error(est_f1, target_f1);

            println!(
                "[{label}] frames={} (exact), f0={est_f0:.2}/{target_f0:.2} Hz ({c_err_f0:+.2}c), f1={est_f1:.2}/{target_f1:.2} Hz ({c_err_f1:+.2}c), orig_440_residue={residue_db:+.1} dB, rms_diff={rms_diff:+.2} dB, peak={out_peak:.3}",
                res.samples.len()
            );

            assert!(
                c_err_f0.abs() <= 5.0,
                "{label}: f0 error {c_err_f0:.2} cents > ±5"
            );
            assert!(
                c_err_f1.abs() <= 5.0,
                "{label}: f1 error {c_err_f1:.2} cents > ±5"
            );
            assert!(
                residue_db <= -20.0,
                "{label}: original 440 Hz residue {residue_db:.2} dB > -20 dB"
            );
            assert!(
                rms_diff.abs() <= 3.0,
                "{label}: rms diff {rms_diff:.2} dB out of ±3.0 dB"
            );
            assert!(out_peak <= 1.0, "{label}: output clipped peak={out_peak}");
        }
    }
}

#[test]
fn s3_chord_transients_simultaneous_and_antialiasing() {
    let frames = SR as usize; // 1.0 s

    // S3-1: A major triad chord (440 + 554.37 + 659.25 Hz)
    let chord_tones = [(440.0, 0.22), (554.37, 0.22), (659.25, 0.22)];
    let chord = synth_tones(frames, SR, &chord_tones);
    let chord_f64 = deinterleave_channel(&chord, 1, 0);
    let chord_int = interior_slice(&chord_f64);
    assert!(max_abs(&chord) <= 0.7);

    let pv_cfg = PitchTimeStretchConfig {
        algorithm: PitchTimeAlgorithm::PhaseVocoderLocked,
        time_stretch_ratio: 1.25,
        pitch_shift_semitones: 3.0,
        ..Default::default()
    };
    let pv_res = process_pitch_time_stretch(&chord, SR, 1, &pv_cfg).expect("S3-1 PV");
    assert_finite_no_neg_zero(&pv_res.samples, "S3-1 PV chord");
    let pv_f64 = deinterleave_channel(&pv_res.samples, 1, 0);
    let pv_int = interior_slice(&pv_f64);
    let shift_factor = 2.0_f64.powf(3.0 / 12.0);
    let pv_target_len = (frames as f64 * 1.25).round() as usize;
    let pv_len_err =
        (pv_res.samples.len() as f64 - pv_target_len as f64).abs() / pv_target_len as f64 * 100.0;
    println!(
        "[S3-1 PV chord 1.25x +3st] frames={} (err={pv_len_err:.3}%), rms_diff={:+.2} dB",
        pv_res.samples.len(),
        rms_db_diff(pv_int, chord_int)
    );
    assert!(pv_len_err <= 1.0);
    for &(base_hz, _) in &chord_tones {
        let target_hz = base_hz * shift_factor;
        let (est_hz, out_mag) = estimate_peak_freq_near(pv_int, SR, target_hz, 35.0);
        let in_mag = dft_mag_at(chord_int, SR, base_hz);
        let c_err = cents_error(est_hz, target_hz);
        let amp_db = 20.0 * (out_mag.max(1e-12) / in_mag.max(1e-12)).log10();
        println!(
            "  PV chord tone {base_hz:.2} -> target {target_hz:.2}, est={est_hz:.2} Hz ({c_err:+.2}c), amp_diff={amp_db:+.2} dB"
        );
        assert!(
            c_err.abs() <= 5.0,
            "PV chord tone {base_hz} drifted {c_err:.2}c"
        );
        assert!(
            amp_db >= -6.0,
            "PV chord tone {base_hz} lost {amp_db:.2} dB"
        );
    }

    let wsola_cfg = PitchTimeStretchConfig {
        algorithm: PitchTimeAlgorithm::Wsola,
        time_stretch_ratio: 1.25,
        pitch_shift_semitones: 3.0,
        ..Default::default()
    };
    let wsola_res = process_pitch_time_stretch(&chord, SR, 1, &wsola_cfg).expect("S3-1 WSOLA");
    assert_finite_no_neg_zero(&wsola_res.samples, "S3-1 WSOLA chord");
    let wsola_f64 = deinterleave_channel(&wsola_res.samples, 1, 0);
    let wsola_rms_diff = rms_db_diff(interior_slice(&wsola_f64), chord_int);
    let wsola_len_err = (wsola_res.samples.len() as f64 - pv_target_len as f64).abs()
        / pv_target_len as f64
        * 100.0;
    println!(
        "[S3-1 WSOLA chord 1.25x +3st] frames={} (err={wsola_len_err:.3}%), rms_diff={wsola_rms_diff:+.2} dB",
        wsola_res.samples.len()
    );
    assert!(wsola_len_err <= 1.0);
    assert!(wsola_rms_diff.abs() <= 3.0);

    // S3-2: Transient preservation (unique metric: output crest factor = peak / RMS)
    let mut trans_in = synth_tones(frames, SR, &[(220.0, 0.12)]);
    for hit in [6_000usize, 18_000, 30_000, 42_000] {
        for offset in 0..96 {
            let env = (-f64::from(offset as u32) / 10.0).exp();
            trans_in[hit + offset] += (0.75 * env) as f32;
        }
    }
    let cfg_off = PitchTimeStretchConfig {
        algorithm: PitchTimeAlgorithm::PhaseVocoderLocked,
        time_stretch_ratio: 1.5,
        preserve_transients: false,
        ..Default::default()
    };
    let cfg_on = PitchTimeStretchConfig {
        algorithm: PitchTimeAlgorithm::PhaseVocoderLocked,
        time_stretch_ratio: 1.5,
        preserve_transients: true,
        transient_sensitivity: 2.0,
        ..Default::default()
    };
    let res_off = process_pitch_time_stretch(&trans_in, SR, 1, &cfg_off).expect("S3-2 off");
    let res_on = process_pitch_time_stretch(&trans_in, SR, 1, &cfg_on).expect("S3-2 on");
    assert_finite_no_neg_zero(&res_off.samples, "S3-2 off");
    assert_finite_no_neg_zero(&res_on.samples, "S3-2 on");
    assert_eq!(res_off.report.transient_resets, 0);
    assert!(
        res_on.report.transient_resets > 0,
        "expected transient resets > 0 when preserve_transients=true"
    );
    let max_diff = res_off
        .samples
        .iter()
        .zip(res_on.samples.iter())
        .fold(0.0_f32, |acc, (&a, &b)| acc.max((a - b).abs()));
    let cf_off = crest_factor(&deinterleave_channel(&res_off.samples, 1, 0));
    let cf_on = crest_factor(&deinterleave_channel(&res_on.samples, 1, 0));
    println!(
        "[S3-2 Transients] resets_off={}, resets_on={}, max_diff={max_diff:.5}, crest_off={cf_off:.3}, crest_on={cf_on:.3}",
        res_off.report.transient_resets, res_on.report.transient_resets
    );
    assert!(
        max_diff > 1e-4,
        "expected non-identical output, diff={max_diff}"
    );
    assert!(
        cf_on > cf_off,
        "expected preserve_transients=true crest factor ({cf_on:.3}) > false ({cf_off:.3})"
    );

    // S3-3a: Simultaneous stretch + pitch shift (both algorithms)
    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        for (ratio, st) in [(1.35_f64, -3.0_f64), (0.8_f64, 7.0_f64)] {
            let tone = synth_tones(frames, SR, &[(440.0, 0.5)]);
            let cfg = PitchTimeStretchConfig {
                algorithm: algo,
                time_stretch_ratio: ratio,
                pitch_shift_semitones: st,
                ..Default::default()
            };
            let res = process_pitch_time_stretch(&tone, SR, 1, &cfg).expect("S3-3a");
            let label = format!("S3-3a {algo:?} ratio={ratio} st={st:+.1}");
            assert_finite_no_neg_zero(&res.samples, &label);
            let target_len = (frames as f64 * ratio).round() as usize;
            let len_err =
                (res.samples.len() as f64 - target_len as f64).abs() / target_len as f64 * 100.0;
            let target_hz = 440.0 * 2.0_f64.powf(st / 12.0);
            let out_f64 = deinterleave_channel(&res.samples, 1, 0);
            let (est_hz, _) =
                estimate_peak_freq_near(interior_slice(&out_f64), SR, target_hz, target_hz * 0.08);
            let c_err = cents_error(est_hz, target_hz);
            println!(
                "[{label}] frames={} (err={len_err:.3}%), est={est_hz:.2}/{target_hz:.2} Hz ({c_err:+.2}c)",
                res.samples.len()
            );
            assert!(len_err <= 1.0);
            assert!(c_err.abs() <= 5.0);
        }
    }

    // S3-3b: Anti-aliasing above Nyquist (14 kHz +12 st -> 28 kHz > 24 kHz Nyquist)
    let tone_14k = synth_tones(frames, SR, &[(14_000.0, 0.5)]);
    let rms_14k_in = rms(interior_slice(&deinterleave_channel(&tone_14k, 1, 0)));
    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        let cfg = PitchTimeStretchConfig {
            algorithm: algo,
            time_stretch_ratio: 1.0,
            pitch_shift_semitones: 12.0,
            ..Default::default()
        };
        let res = process_pitch_time_stretch(&tone_14k, SR, 1, &cfg).expect("S3-3b 14k");
        assert_finite_no_neg_zero(&res.samples, "S3-3b 14k");
        let out_f64 = deinterleave_channel(&res.samples, 1, 0);
        let out_int = interior_slice(&out_f64);
        let att_db = 20.0 * (rms(out_int).max(1e-12) / rms_14k_in.max(1e-12)).log10();
        println!("[S3-3b 14kHz +12st {algo:?}] total_output_vs_input={att_db:+.1} dB");
        assert!(
            att_db <= -30.0,
            "14 kHz +12 st {algo:?} aliasing not suppressed: {att_db:.1} dB"
        );
    }

    // S3-3c: Anti-aliasing within Nyquist (10 kHz +12 st -> 20 kHz < 24 kHz Nyquist)
    let tone_10k = synth_tones(frames, SR, &[(10_000.0, 0.5)]);
    let in_10k_f64 = deinterleave_channel(&tone_10k, 1, 0);
    let in_10k_int = interior_slice(&in_10k_f64);
    let in_10k_mag = dft_mag_at(in_10k_int, SR, 10_000.0);
    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        let cfg = PitchTimeStretchConfig {
            algorithm: algo,
            time_stretch_ratio: 1.0,
            pitch_shift_semitones: 12.0,
            ..Default::default()
        };
        let res = process_pitch_time_stretch(&tone_10k, SR, 1, &cfg).expect("S3-3c 10k");
        assert_finite_no_neg_zero(&res.samples, "S3-3c 10k");
        let out_f64 = deinterleave_channel(&res.samples, 1, 0);
        let out_int = interior_slice(&out_f64);
        let (est_hz, target_mag) = estimate_peak_freq_near(out_int, SR, 20_000.0, 200.0);
        let c_err = cents_error(est_hz, 20_000.0);
        let keep_db = 20.0 * (target_mag.max(1e-12) / in_10k_mag.max(1e-12)).log10();

        // Check out-of-band energy across low..18kHz (aliasing regions)
        let mut worst_oob_db = f64::NEG_INFINITY;
        for f in (500..=18_000).step_by(500) {
            let m = dft_mag_at(out_int, SR, f64::from(f));
            let db = 20.0 * (m.max(1e-12) / target_mag.max(1e-12)).log10();
            if db > worst_oob_db {
                worst_oob_db = db;
            }
        }
        println!(
            "[S3-3c 10kHz->20kHz {algo:?}] est={est_hz:.2} Hz ({c_err:+.2}c), keep={keep_db:+.2} dB, worst_oob={worst_oob_db:+.1} dB"
        );
        assert!(c_err.abs() <= 5.0, "{algo:?}: 20 kHz err {c_err:.2}c");
        assert!(
            keep_db >= -6.0,
            "{algo:?}: 20 kHz attenuated {keep_db:.2} dB"
        );
        assert!(
            worst_oob_db <= -30.0,
            "{algo:?}: out-of-band spur {worst_oob_db:.1} dB > -30 dB"
        );
    }
}

#[test]
fn s4_stereo_coherence_unity_dry_wet_and_limiter() {
    let frames = SR as usize / 2; // 0.5 s
    let mono = synth_tones(frames, SR, &[(440.0, 0.35), (660.0, 0.2)]);
    let panned = to_stereo(&mono, 1.0, 0.3);
    let in_l = deinterleave_channel(&panned, 2, 0);
    let in_r = deinterleave_channel(&panned, 2, 1);
    let in_pan_db = 20.0 * (rms(&in_l) / rms(&in_r)).log10();

    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        // Fixed pan preservation under stretch and pitch shift
        for (ratio, st) in [(1.25_f64, 0.0_f64), (1.0_f64, 4.0_f64)] {
            let cfg = PitchTimeStretchConfig {
                algorithm: algo,
                time_stretch_ratio: ratio,
                pitch_shift_semitones: st,
                ..Default::default()
            };
            let res = process_pitch_time_stretch(&panned, SR, 2, &cfg).expect("S4-1 pan");
            assert_finite_no_neg_zero(&res.samples, "S4-1 pan");
            let out_l = deinterleave_channel(&res.samples, 2, 0);
            let out_r = deinterleave_channel(&res.samples, 2, 1);
            let out_pan_db =
                20.0 * (rms(interior_slice(&out_l)) / rms(interior_slice(&out_r))).log10();
            let pan_err = (out_pan_db - in_pan_db).abs();
            println!(
                "[S4-1 pan {algo:?} r={ratio} st={st:+.1}] in={in_pan_db:+.2} dB, out={out_pan_db:+.2} dB, err={pan_err:.4} dB"
            );
            assert!(pan_err <= 0.5, "pan drift {pan_err:.4} dB > 0.5 dB");
        }

        // Center (L == R) non-unity coherence
        let center = to_stereo(&mono, 0.8, 0.8);
        let cfg_non_unity = PitchTimeStretchConfig {
            algorithm: algo,
            time_stretch_ratio: 1.25,
            pitch_shift_semitones: 4.0,
            ..Default::default()
        };
        let c_res =
            process_pitch_time_stretch(&center, SR, 2, &cfg_non_unity).expect("S4-1 center");
        let cl = deinterleave_channel(&c_res.samples, 2, 0);
        let cr = deinterleave_channel(&c_res.samples, 2, 1);
        let c_corr = pearson_corr(interior_slice(&cl), interior_slice(&cr));
        let c_diff_rms = {
            let il = interior_slice(&cl);
            let ir = interior_slice(&cr);
            let diff: Vec<f64> = il.iter().zip(ir.iter()).map(|(&l, &r)| l - r).collect();
            rms(&diff)
        };
        println!("[S4-1 center {algo:?}] corr={c_corr:.6}, diff_rms={c_diff_rms:.2e}");
        assert!(c_corr >= 0.999, "center correlation too low: {c_corr}");
        assert!(
            c_diff_rms <= 1e-5,
            "center L/R diff RMS too high: {c_diff_rms}"
        );

        // Anti-phase (L == -R) non-unity non-cancellation
        let anti = to_stereo(&mono, 0.8, -0.8);
        let a_in_rms = rms(&deinterleave_channel(&anti, 2, 0));
        let a_res = process_pitch_time_stretch(&anti, SR, 2, &cfg_non_unity).expect("S4-1 anti");
        let al = deinterleave_channel(&a_res.samples, 2, 0);
        let ar = deinterleave_channel(&a_res.samples, 2, 1);
        let a_corr = pearson_corr(interior_slice(&al), interior_slice(&ar));
        let a_rms_diff = 20.0 * (rms(interior_slice(&al)).max(1e-12) / a_in_rms.max(1e-12)).log10();
        println!("[S4-1 anti-phase {algo:?}] corr={a_corr:.6}, rms_diff={a_rms_diff:+.2} dB");
        assert!(
            a_rms_diff.abs() <= 3.0,
            "anti-phase energy lost: {a_rms_diff:.2} dB"
        );
        assert!(a_corr <= -0.999, "anti-phase correlation broken: {a_corr}");

        // Unity transparency (1.0x, 0.0 st)
        let cfg_unity = PitchTimeStretchConfig {
            algorithm: algo,
            time_stretch_ratio: 1.0,
            pitch_shift_semitones: 0.0,
            ..Default::default()
        };
        let u_res = process_pitch_time_stretch(&panned, SR, 2, &cfg_unity).expect("S4-2 unity");
        assert_finite_no_neg_zero(&u_res.samples, "S4-2 unity");
        let u_snr = snr_db(&panned, &u_res.samples);
        println!("[S4-2 unity {algo:?}] SNR={u_snr:.1} dB");
        assert!(
            u_snr.is_infinite() || u_snr > 80.0,
            "unity SNR too low: {u_snr}"
        );
    }

    // Dry/Wet mix (0.0, 0.5, 1.0)
    let wet_cfg = PitchTimeStretchConfig {
        time_stretch_ratio: 1.0,
        pitch_shift_semitones: 5.0,
        dry_wet_mix: 1.0,
        ..Default::default()
    };
    let dry_cfg = PitchTimeStretchConfig {
        dry_wet_mix: 0.0,
        ..wet_cfg.clone()
    };
    let mid_cfg = PitchTimeStretchConfig {
        dry_wet_mix: 0.5,
        ..wet_cfg.clone()
    };
    let wet = process_pitch_time_stretch(&mono, SR, 1, &wet_cfg).expect("wet");
    let dry = process_pitch_time_stretch(&mono, SR, 1, &dry_cfg).expect("dry");
    let mid = process_pitch_time_stretch(&mono, SR, 1, &mid_cfg).expect("mid");
    for (&o, &i) in dry.samples.iter().zip(mono.iter()) {
        let expected = if i == 0.0 { 0.0_f32 } else { i };
        assert_eq!(
            o.to_bits(),
            expected.to_bits(),
            "dry_wet=0.0 must match input"
        );
    }
    let max_mix_err = mid
        .samples
        .iter()
        .zip(mono.iter().zip(wet.samples.iter()))
        .fold(0.0_f64, |acc, (&m, (&d, &w))| {
            let expected = 0.5 * f64::from(d) + 0.5 * f64::from(w);
            acc.max((f64::from(m) - expected).abs())
        });
    println!("[S4-2 dry_wet=0.5] max_blend_err={max_mix_err:.2e}");
    assert!(max_mix_err <= 1e-5);
    assert_ne!(mid.samples, dry.samples);
    assert_ne!(mid.samples, wet.samples);

    // Limiter ceiling = Some(0.5) on hot signal
    let hot = synth_tones(frames, SR, &[(440.0, 0.95)]);
    let unlim = process_pitch_time_stretch(
        &hot,
        SR,
        1,
        &PitchTimeStretchConfig {
            time_stretch_ratio: 1.0,
            pitch_shift_semitones: 3.0,
            limiter_ceiling_linear: None,
            ..Default::default()
        },
    )
    .expect("unlim");
    assert!(
        max_abs(&unlim.samples) > 0.5,
        "precondition: unlimited peak must exceed 0.5"
    );
    let lim = process_pitch_time_stretch(
        &hot,
        SR,
        1,
        &PitchTimeStretchConfig {
            time_stretch_ratio: 1.0,
            pitch_shift_semitones: 3.0,
            limiter_ceiling_linear: Some(0.5),
            ..Default::default()
        },
    )
    .expect("lim");
    assert_finite_no_neg_zero(&lim.samples, "S4-3 limiter");
    let lim_peak = max_abs(&lim.samples);
    let lim_rms_diff = rms_db_diff(
        &deinterleave_channel(&lim.samples, 1, 0),
        &deinterleave_channel(&hot, 1, 0),
    );
    println!(
        "[S4-3 limiter 0.5] engaged={}, peak={lim_peak:.4}, rms_diff={lim_rms_diff:+.2} dB",
        lim.report.limiter_engaged
    );
    assert!(lim.report.limiter_engaged);
    assert!(lim_peak <= 0.5);
    assert!(lim.report.peak_linear <= 0.5);
    assert!(lim_peak >= 0.40);
    assert!(lim_rms_diff >= -12.0);

    // Non-dyadic ceiling Some(0.3): verify strict f64 ceiling (no f32 round-up past 0.3)
    let lim_03 = process_pitch_time_stretch(
        &hot,
        SR,
        1,
        &PitchTimeStretchConfig {
            time_stretch_ratio: 1.0,
            pitch_shift_semitones: 3.0,
            limiter_ceiling_linear: Some(0.3),
            ..Default::default()
        },
    )
    .expect("lim 0.3");
    assert_finite_no_neg_zero(&lim_03.samples, "S4-3 limiter 0.3");
    assert!(lim_03.report.limiter_engaged);
    assert!(max_abs(&lim_03.samples) <= 0.3);
    assert!(lim_03.report.peak_linear <= 0.3);
    assert!(max_abs(&lim_03.samples) >= 0.25);
}

#[test]
fn s5_boundaries_invalid_inputs_budget_and_determinism() {
    let base = synth_tones(4096, SR, &[(440.0, 0.3)]);
    let valid_cfg = PitchTimeStretchConfig::default();

    // Sample rates
    for bad_sr in [0_u32, 7_999, 192_001] {
        assert!(matches!(
            process_pitch_time_stretch(&base, bad_sr, 1, &valid_cfg),
            Err(AudioDspError::InvalidConfig(_))
        ));
    }
    for ok_sr in [8_000_u32, 44_100, 48_000, 192_000] {
        let short = synth_tones(512, ok_sr, &[(440.0, 0.3)]);
        let res = process_pitch_time_stretch(
            &short,
            ok_sr,
            1,
            &PitchTimeStretchConfig {
                time_stretch_ratio: 1.25,
                pitch_shift_semitones: 2.0,
                ..Default::default()
            },
        )
        .expect("ok sr non-unity");
        assert_finite_no_neg_zero(&res.samples, "ok_sr");
    }

    // Channels & buffer alignment
    assert!(matches!(
        process_pitch_time_stretch(&[], SR, 1, &valid_cfg),
        Err(AudioDspError::InvalidConfig(_))
    ));
    for bad_ch in [0usize, 3, 8] {
        assert!(matches!(
            process_pitch_time_stretch(&base, SR, bad_ch, &valid_cfg),
            Err(AudioDspError::InvalidConfig(_))
        ));
    }
    assert!(matches!(
        process_pitch_time_stretch(&base[..101], SR, 2, &valid_cfg),
        Err(AudioDspError::InvalidConfig(_))
    ));

    // Non-finite samples including negative NaN
    for bad_sample in [
        f32::NAN,
        f32::from_bits(f32::NAN.to_bits() | 0x8000_0000),
        f32::INFINITY,
        f32::NEG_INFINITY,
    ] {
        let mut bad_buf = base.clone();
        bad_buf[17] = bad_sample;
        assert!(matches!(
            process_pitch_time_stretch(&bad_buf, SR, 1, &valid_cfg),
            Err(AudioDspError::InvalidConfig(_))
        ));
    }

    // Invalid config parameters
    let neg_nan_f64 = f64::from_bits(f64::NAN.to_bits() | 0x8000_0000_0000_0000);
    let bad_cfgs = [
        PitchTimeStretchConfig {
            time_stretch_ratio: 0.24,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            time_stretch_ratio: 4.01,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            time_stretch_ratio: f64::NAN,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            time_stretch_ratio: f64::INFINITY,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            pitch_shift_semitones: -24.1,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            pitch_shift_semitones: 24.1,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            pitch_shift_semitones: neg_nan_f64,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            fft_size: 512,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            fft_size: 1536,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            fft_size: 8192,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            transient_sensitivity: 0.4,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            transient_sensitivity: 5.1,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            transient_sensitivity: f64::NEG_INFINITY,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            dry_wet_mix: -0.01,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            dry_wet_mix: 1.01,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            dry_wet_mix: f64::NAN,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            time_stretch_ratio: 1.2,
            dry_wet_mix: 0.5,
            ..Default::default()
        },
        PitchTimeStretchConfig {
            limiter_ceiling_linear: Some(0.0),
            ..Default::default()
        },
        PitchTimeStretchConfig {
            limiter_ceiling_linear: Some(-0.1),
            ..Default::default()
        },
        PitchTimeStretchConfig {
            limiter_ceiling_linear: Some(1.1),
            ..Default::default()
        },
        PitchTimeStretchConfig {
            limiter_ceiling_linear: Some(f64::NAN),
            ..Default::default()
        },
        PitchTimeStretchConfig {
            limiter_ceiling_linear: Some(neg_nan_f64),
            ..Default::default()
        },
        PitchTimeStretchConfig {
            limiter_ceiling_linear: Some(f64::INFINITY),
            ..Default::default()
        },
        PitchTimeStretchConfig {
            limiter_ceiling_linear: Some(f64::NEG_INFINITY),
            ..Default::default()
        },
    ];
    for (idx, cfg) in bad_cfgs.iter().enumerate() {
        assert!(
            matches!(
                process_pitch_time_stretch(&base, SR, 1, cfg),
                Err(AudioDspError::InvalidConfig(_))
            ),
            "bad config #{idx} was not rejected: {cfg:?}"
        );
    }

    // Zero-allocation OOM & overflow budget guards
    assert!(matches!(
        validate_pitch_time_budget(MAX_PITCH_TIME_INPUT_SAMPLES + 1, 1, 1.0),
        Err(AudioDspError::InvalidConfig(_))
    ));
    // Input fits in budget, but 4.0x stretch exceeds output budget
    let valid_input_frames_stereo = (MAX_PITCH_TIME_OUTPUT_SAMPLES / 2) / 2; // half budget
    assert!(validate_pitch_time_budget(valid_input_frames_stereo, 2, 1.0).is_ok());
    assert!(matches!(
        validate_pitch_time_budget(valid_input_frames_stereo, 2, 4.0),
        Err(AudioDspError::InvalidConfig(_))
    ));
    assert!(matches!(
        validate_pitch_time_budget(usize::MAX / 2 + 10, 2, 1.0),
        Err(AudioDspError::InvalidConfig(_))
    ));

    // Valid extremes: fft_size 1024/2048/4096, ratio 0.25/4.0, semitones -24/+24, -0.0 config
    for fft_size in [1024usize, 2048, 4096] {
        let res = process_pitch_time_stretch(
            &base,
            SR,
            1,
            &PitchTimeStretchConfig {
                fft_size,
                time_stretch_ratio: 1.2,
                pitch_shift_semitones: 2.0,
                ..Default::default()
            },
        )
        .expect("fft size valid");
        assert_finite_no_neg_zero(&res.samples, "fft_size");
    }
    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        for (ratio, st) in [
            (0.25, -24.0),
            (0.25, 24.0),
            (4.0, -24.0),
            (4.0, 24.0),
            (1.0, -0.0),
        ] {
            let res = process_pitch_time_stretch(
                &base,
                SR,
                1,
                &PitchTimeStretchConfig {
                    algorithm: algo,
                    time_stretch_ratio: ratio,
                    pitch_shift_semitones: st,
                    dry_wet_mix: if ratio == 1.0 { -0.0 } else { 1.0 },
                    ..Default::default()
                },
            )
            .expect("extreme valid");
            assert_finite_no_neg_zero(&res.samples, "extreme");
        }
    }

    // Silence with -0.0 -> all +0.0 (to_bits() == 0)
    let silence = vec![-0.0_f32; 4096];
    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        let res = process_pitch_time_stretch(
            &silence,
            SR,
            1,
            &PitchTimeStretchConfig {
                algorithm: algo,
                time_stretch_ratio: 1.25,
                pitch_shift_semitones: 3.0,
                ..Default::default()
            },
        )
        .expect("silence");
        let target = (4096.0 * 1.25_f64).round() as usize;
        assert_eq!(res.samples.len(), target);
        assert!(res.samples.iter().all(|&s| s.to_bits() == 0));
    }

    // Very short buffers (< window size)
    for short_len in [1usize, 17, 256, 1023, 2047] {
        let short = synth_tones(short_len, SR, &[(440.0, 0.3)]);
        for algo in [
            PitchTimeAlgorithm::PhaseVocoderLocked,
            PitchTimeAlgorithm::Wsola,
        ] {
            let r_eq = process_pitch_time_stretch(
                &short,
                SR,
                1,
                &PitchTimeStretchConfig {
                    algorithm: algo,
                    time_stretch_ratio: 1.0,
                    pitch_shift_semitones: 4.0,
                    ..Default::default()
                },
            )
            .expect("short eq");
            assert_eq!(r_eq.samples.len(), short_len);
            assert_finite_no_neg_zero(&r_eq.samples, "short eq");

            for ratio in [0.25_f64, 1.5_f64] {
                let r_st = process_pitch_time_stretch(
                    &short,
                    SR,
                    1,
                    &PitchTimeStretchConfig {
                        algorithm: algo,
                        time_stretch_ratio: ratio,
                        pitch_shift_semitones: 0.0,
                        ..Default::default()
                    },
                )
                .expect("short stretch");
                let expected = ((short_len as f64 * ratio).round() as usize).max(1);
                let diff = r_st.samples.len().abs_diff(expected);
                assert!(diff <= 1 || (diff as f64 / expected as f64) <= 0.01);
                assert_finite_no_neg_zero(&r_st.samples, "short stretch");
            }
        }
    }

    // Bit-exact determinism (mono & stereo, both algorithms)
    let stereo = to_stereo(&base, 0.9, 0.4);
    for algo in [
        PitchTimeAlgorithm::PhaseVocoderLocked,
        PitchTimeAlgorithm::Wsola,
    ] {
        for (buf, ch) in [(&base[..], 1usize), (&stereo[..], 2usize)] {
            let cfg = PitchTimeStretchConfig {
                algorithm: algo,
                time_stretch_ratio: 1.3,
                pitch_shift_semitones: -2.0,
                ..Default::default()
            };
            let a = process_pitch_time_stretch(buf, SR, ch, &cfg).expect("det A");
            let b = process_pitch_time_stretch(buf, SR, ch, &cfg).expect("det B");
            assert_eq!(a.samples.len(), b.samples.len());
            assert!(a
                .samples
                .iter()
                .zip(b.samples.iter())
                .all(|(&x, &y)| x.to_bits() == y.to_bits()));
            assert_eq!(a.report, b.report);
        }
    }
    println!("[S5] All boundary, invalid-input, budget, short-audio, silence, and determinism checks PASSED");
}
