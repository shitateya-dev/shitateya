use std::f64::consts::PI;

use shitateya_core::features::audio_dsp::domain::{
    compute_soft_knee_gain_reduction_db, process_multiband_dynamics, validate_multiband_budget,
    BandDynamicsConfig, LinkwitzRiley4BandSplitter, MultibandDynamicsConfig,
    MAX_MULTIBAND_INPUT_SAMPLES,
};

const SR: u32 = 48_000;

fn linear_to_db(v: f64) -> f64 {
    20.0 * v.max(1e-12).log10()
}

fn db_to_linear(db: f64) -> f64 {
    10.0_f64.powf(db / 20.0)
}

fn gen_stereo_sine(
    frames: usize,
    sample_rate: u32,
    freq_hz: f64,
    amp_l: f64,
    amp_r: f64,
) -> Vec<f32> {
    let mut out = Vec::with_capacity(frames * 2);
    let sr = f64::from(sample_rate);
    for i in 0..frames {
        let phase = 2.0 * PI * freq_hz * (i as f64) / sr;
        let s = phase.sin();
        out.push((s * amp_l) as f32);
        out.push((s * amp_r) as f32);
    }
    out
}

fn rms_stereo_slice(samples: &[f32], start_frame: usize, end_frame: usize) -> f64 {
    let slice = &samples[start_frame * 2..end_frame * 2];
    let sum_sq = slice.iter().fold(0.0_f64, |acc, &s| {
        let v = f64::from(s);
        acc + v * v
    });
    (sum_sq / slice.len() as f64).sqrt()
}

fn rms_mono_slice(samples: &[f32], start_frame: usize, end_frame: usize) -> f64 {
    let slice = &samples[start_frame..end_frame];
    let sum_sq = slice.iter().fold(0.0_f64, |acc, &s| {
        let v = f64::from(s);
        acc + v * v
    });
    (sum_sq / slice.len() as f64).sqrt()
}

/// Computes single-frequency RMS amplitude via exact DFT projection (with Hann window
/// to minimize spectral leakage on non-integer-cycle frequencies).
fn dft_tone_amp_channel(
    interleaved: &[f32],
    channels: usize,
    ch: usize,
    start_frame: usize,
    end_frame: usize,
    sample_rate: u32,
    freq_hz: f64,
) -> f64 {
    let n = end_frame - start_frame;
    let sr = f64::from(sample_rate);
    let omega = 2.0 * PI * freq_hz / sr;
    let mut re = 0.0_f64;
    let mut im = 0.0_f64;
    let mut w_sum = 0.0_f64;
    for k in 0..n {
        let w = 0.5 * (1.0 - (2.0 * PI * k as f64 / n as f64).cos());
        let x = f64::from(interleaved[(start_frame + k) * channels + ch]) * w;
        let angle = omega * k as f64;
        re += x * angle.cos();
        im -= x * angle.sin();
        w_sum += w;
    }
    2.0 * (re * re + im * im).sqrt() / w_sum.max(1e-12)
}

#[test]
fn s1_lr4_flat_resynthesis_and_crossover_points() {
    let frames = (SR as usize) / 2; // 0.5 s
    let warmup = (SR as usize) / 10; // 100 ms
    let freqs = [50.0, 120.0, 400.0, 1200.0, 3000.0, 6000.0, 12_000.0];
    let config = MultibandDynamicsConfig::default();

    let mut max_abs_dev_db = 0.0_f64;
    for &freq in &freqs {
        let input = gen_stereo_sine(frames, SR, freq, 0.5, 0.5);
        let result = process_multiband_dynamics(&input, SR, 2, &config).expect("S1 process ok");
        let in_rms = rms_stereo_slice(&input, warmup, frames);
        let out_rms = rms_stereo_slice(&result.samples, warmup, frames);
        let diff_db = linear_to_db(out_rms / in_rms);
        max_abs_dev_db = max_abs_dev_db.max(diff_db.abs());
        println!("S1 flat resynthesis @ {freq:>7.1} Hz: diff = {diff_db:+.6} dB");
        assert!(
            diff_db.abs() <= 0.15,
            "S1 failed @ {freq} Hz: diff {diff_db:+.6} dB exceeds ±0.15 dB"
        );
    }
    println!("S1 max tone deviation: {max_abs_dev_db:.6} dB (limit ±0.15 dB)");

    // Direct LinkwitzRiley4BandSplitter 20 Hz ..= 20 kHz sweep (±0.05 dB)
    let sweep_freqs = [
        20.0, 31.5, 63.0, 120.0, 250.0, 400.0, 800.0, 1200.0, 2000.0, 3000.0, 6000.0, 10_000.0,
        16_000.0, 20_000.0,
    ];
    let mut splitter_max_dev = 0.0_f64;
    for &freq in &sweep_freqs {
        let mut splitter = LinkwitzRiley4BandSplitter::new(SR, [120.0, 1200.0, 6000.0]).unwrap();
        let mut in_sq = 0.0_f64;
        let mut sum_sq = 0.0_f64;
        let sr = f64::from(SR);
        let sweep_frames = SR as usize; // 1.0 s total
        let sweep_warmup = (SR as usize) / 2; // 500 ms warmup (10 full cycles even at 20 Hz)
        for i in 0..sweep_frames {
            let x = (2.0 * PI * freq * (i as f64) / sr).sin();
            let bands = splitter.split_sample(x);
            let y = bands[0] + bands[1] + bands[2] + bands[3];
            if i >= sweep_warmup {
                in_sq += x * x;
                sum_sq += y * y;
            }
        }
        let dev_db = linear_to_db((sum_sq / in_sq).sqrt());
        splitter_max_dev = splitter_max_dev.max(dev_db.abs());
        assert!(
            dev_db.abs() <= 0.05,
            "Splitter sweep @ {freq} Hz exceeded ±0.05 dB: {dev_db:+.6} dB"
        );
    }
    println!("S1 splitter 20Hz-20kHz max dev: {splitter_max_dev:.9} dB (limit ±0.05 dB)");

    // Check -6 dB ± 0.5 dB crossing at each crossover frequency and band ordering
    let xo = [120.0, 1200.0, 6000.0];
    for (idx, &fc) in xo.iter().enumerate() {
        let mut splitter = LinkwitzRiley4BandSplitter::new(SR, xo).unwrap();
        let mut in_sq = 0.0_f64;
        let mut band_sq = [0.0_f64; 4];
        let sr = f64::from(SR);
        for i in 0..frames {
            let x = (2.0 * PI * fc * (i as f64) / sr).sin();
            let bands = splitter.split_sample(x);
            if i >= warmup {
                in_sq += x * x;
                for (acc, &b) in band_sq.iter_mut().zip(bands.iter()) {
                    *acc += b * b;
                }
            }
        }
        let lower_db = linear_to_db((band_sq[idx] / in_sq).sqrt());
        let upper_db = linear_to_db((band_sq[idx + 1] / in_sq).sqrt());
        println!(
            "S1 crossover @ {fc:>6.1} Hz: band[{idx}]={lower_db:+.3} dB, band[{}]={upper_db:+.3} dB",
            idx + 1
        );
        assert!(
            (lower_db + 6.0).abs() <= 0.5,
            "band[{idx}] @ {fc} Hz expected -6.0 ± 0.5 dB, got {lower_db:+.3} dB"
        );
        assert!(
            (upper_db + 6.0).abs() <= 0.5,
            "band[{}] @ {fc} Hz expected -6.0 ± 0.5 dB, got {upper_db:+.3} dB",
            idx + 1
        );
    }

    // Verify band frequency ordering (dominant band at 50, 400, 3000, 12000 Hz)
    let ordered_tests = [(50.0, 0), (400.0, 1), (3000.0, 2), (12_000.0, 3)];
    for &(freq, expected_band) in &ordered_tests {
        let mut splitter = LinkwitzRiley4BandSplitter::new(SR, xo).unwrap();
        let mut band_sq = [0.0_f64; 4];
        let sr = f64::from(SR);
        for i in 0..frames {
            let x = (2.0 * PI * freq * (i as f64) / sr).sin();
            let bands = splitter.split_sample(x);
            if i >= warmup {
                for (acc, &b) in band_sq.iter_mut().zip(bands.iter()) {
                    *acc += b * b;
                }
            }
        }
        let (max_idx, _) = band_sq
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .unwrap();
        assert_eq!(
            max_idx, expected_band,
            "Expected band {expected_band} to dominate @ {freq} Hz, got band {max_idx}"
        );
    }
}

#[test]
fn s2_multiband_independence_no_pumping_and_mid_separation() {
    let frames = (SR as usize) / 2; // 0.5 s
    let eval_start = (SR as usize) * 15 / 100; // skip first 150 ms
    let amp_60 = db_to_linear(-3.0);
    let amp_8k = db_to_linear(-18.0);
    let sr = f64::from(SR);

    let mut input = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / sr;
        let s =
            (amp_60 * (2.0 * PI * 60.0 * t).sin() + amp_8k * (2.0 * PI * 8000.0 * t).sin()) as f32;
        input.push(s);
        input.push(s);
    }

    let mut config = MultibandDynamicsConfig::default();
    config.bands[0] = BandDynamicsConfig {
        threshold_db: -24.0,
        ratio: 8.0,
        knee_db: 0.0,
        attack_ms: 2.0,
        release_ms: 80.0,
        ..BandDynamicsConfig::default()
    };

    let result = process_multiband_dynamics(&input, SR, 2, &config).expect("S2 process ok");

    let in_60 = dft_tone_amp_channel(&input, 2, 0, eval_start, frames, SR, 60.0);
    let out_60 = dft_tone_amp_channel(&result.samples, 2, 0, eval_start, frames, SR, 60.0);
    let gr_60_db = linear_to_db(in_60 / out_60);

    let in_8k = dft_tone_amp_channel(&input, 2, 0, eval_start, frames, SR, 8000.0);
    let out_8k = dft_tone_amp_channel(&result.samples, 2, 0, eval_start, frames, SR, 8000.0);
    let delta_8k_db = linear_to_db(out_8k / in_8k).abs();

    println!(
        "S2 non-pumping: 60Hz GR={gr_60_db:.3} dB (>10 dB), 8kHz delta={delta_8k_db:.6} dB (<0.5 dB), band0_peak_gr={:.3} dB, band3_peak_gr={:.3} dB",
        result.report.bands[0].peak_gain_reduction_db,
        result.report.bands[3].peak_gain_reduction_db,
    );
    assert!(
        gr_60_db > 10.0,
        "Expected 60 Hz gain reduction > 10 dB, got {gr_60_db:.3} dB"
    );
    assert!(
        delta_8k_db < 0.5,
        "Expected 8 kHz pumping delta < 0.5 dB, got {delta_8k_db:.6} dB"
    );
    assert!(result.report.bands[0].peak_gain_reduction_db > 10.0);
    assert_eq!(result.report.bands[3].peak_gain_reduction_db, 0.0);

    // Mid-band separation: 400 Hz (Band 1) vs 3000 Hz (Band 2)
    let mut mid_input = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / sr;
        let s = (0.3 * (2.0 * PI * 400.0 * t).sin() + 0.3 * (2.0 * PI * 3000.0 * t).sin()) as f32;
        mid_input.push(s);
        mid_input.push(s);
    }

    let mut solo_b1 = MultibandDynamicsConfig::default();
    solo_b1.bands[1].solo = true;
    let res_b1 = process_multiband_dynamics(&mid_input, SR, 2, &solo_b1).unwrap();
    let b1_400 = dft_tone_amp_channel(&res_b1.samples, 2, 0, eval_start, frames, SR, 400.0);
    let b1_3k = dft_tone_amp_channel(&res_b1.samples, 2, 0, eval_start, frames, SR, 3000.0);
    let sep_b1_db = linear_to_db(b1_400 / b1_3k);

    let mut solo_b2 = MultibandDynamicsConfig::default();
    solo_b2.bands[2].solo = true;
    let res_b2 = process_multiband_dynamics(&mid_input, SR, 2, &solo_b2).unwrap();
    let b2_400 = dft_tone_amp_channel(&res_b2.samples, 2, 0, eval_start, frames, SR, 400.0);
    let b2_3k = dft_tone_amp_channel(&res_b2.samples, 2, 0, eval_start, frames, SR, 3000.0);
    let sep_b2_db = linear_to_db(b2_3k / b2_400);

    println!("S2 mid separation: band1 solo 400/3k={sep_b1_db:.2} dB, band2 solo 3k/400={sep_b2_db:.2} dB");
    assert!(
        sep_b1_db > 30.0,
        "Band 1 solo separation too low: {sep_b1_db:.2} dB"
    );
    assert!(
        sep_b2_db > 30.0,
        "Band 2 solo separation too low: {sep_b2_db:.2} dB"
    );
}

#[test]
fn s3_ms_stereo_imager_solo_mute_bypass_soft_knee_and_dry_wet() {
    let frames = (SR as usize) / 2;
    let warmup = (SR as usize) / 10;
    let sr = f64::from(SR);

    // 80 Hz (Band 0) + 10 kHz (Band 3), panned L=1.0, R=0.2 ratio (scaled by 0.4 to avoid clipping)
    let mut input = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / sr;
        let base = (2.0 * PI * 80.0 * t).sin() + (2.0 * PI * 10_000.0 * t).sin();
        input.push((0.4 * base) as f32);
        input.push((0.4 * 0.2 * base) as f32);
    }

    let unity_cfg = MultibandDynamicsConfig::default();
    let unity_res = process_multiband_dynamics(&input, SR, 2, &unity_cfg).unwrap();

    let mut ms_cfg = MultibandDynamicsConfig::default();
    ms_cfg.bands[0].stereo_width = 0.0; // mono-ize low
    ms_cfg.bands[3].stereo_width = 1.8; // widen high
    let ms_res = process_multiband_dynamics(&input, SR, 2, &ms_cfg).unwrap();

    let side_ratio = |buf: &[f32], freq: f64| -> f64 {
        let l = dft_tone_amp_channel(buf, 2, 0, warmup, frames, SR, freq);
        let r = dft_tone_amp_channel(buf, 2, 1, warmup, frames, SR, freq);
        (l - r).abs() / (l + r).max(1e-12)
    };

    let sr_80_unity = side_ratio(&unity_res.samples, 80.0);
    let sr_80_ms = side_ratio(&ms_res.samples, 80.0);
    let sr_10k_unity = side_ratio(&unity_res.samples, 10_000.0);
    let sr_10k_ms = side_ratio(&ms_res.samples, 10_000.0);

    // Measure Band 3 correlation directly using solo=true so Band 3 energy isn't masked
    let mut solo_h_unity = unity_cfg.clone();
    solo_h_unity.bands[3].solo = true;
    let corr_h_unity = process_multiband_dynamics(&input, SR, 2, &solo_h_unity)
        .unwrap()
        .report
        .bands[3]
        .stereo_correlation;
    let mut solo_h_wide = ms_cfg.clone();
    solo_h_wide.bands[3].solo = true;
    let corr_h_wide = process_multiband_dynamics(&input, SR, 2, &solo_h_wide)
        .unwrap()
        .report
        .bands[3]
        .stereo_correlation;

    // Measure Band 0 solo output directly (pure mono-ized Band 0)
    let mut solo_l_mono = ms_cfg.clone();
    solo_l_mono.bands[0].solo = true;
    let solo_l_res = process_multiband_dynamics(&input, SR, 2, &solo_l_mono).unwrap();
    let sr_80_band0_solo = side_ratio(&solo_l_res.samples, 80.0);
    let corr_l_mono = solo_l_res.report.bands[0].stereo_correlation;

    println!(
        "S3 M/S: 80Hz summed side_ratio {sr_80_unity:.4} -> {sr_80_ms:.4} (band0 solo side_ratio={sr_80_band0_solo:.6}, corr={corr_l_mono:.6}), 10kHz side_ratio {sr_10k_unity:.4} -> {sr_10k_ms:.4} (corr {corr_h_unity:.4} -> {corr_h_wide:.4})"
    );
    // On the 4-band sum, LR4 at 120 Hz naturally passes ~16.5% of 80 Hz into Band 1 (width=1.0),
    // reducing 80 Hz side_ratio from 0.6667 down to ~0.110 while Band 0 solo is strictly mono.
    assert!(
        sr_80_ms < 0.15 && sr_80_ms < sr_80_unity * 0.25,
        "80 Hz summed side_ratio should drop sharply, got {sr_80_ms}"
    );
    assert!(
        sr_80_band0_solo < 0.001,
        "Band 0 solo 80 Hz should be strictly mono-ized, got side_ratio={sr_80_band0_solo}"
    );
    assert!(
        corr_l_mono >= 0.999,
        "Band 0 correlation should be >= 0.999, got {corr_l_mono}"
    );
    assert!(
        sr_10k_ms > sr_10k_unity + 0.15,
        "10 kHz side ratio should increase clearly"
    );
    assert!(
        corr_h_wide < corr_h_unity,
        "Band 3 stereo correlation should decrease when widened"
    );

    // Non-target independence: Band 0 width=0.0 must not mono-ize 10 kHz
    let mut only_low_mono = MultibandDynamicsConfig::default();
    only_low_mono.bands[0].stereo_width = 0.0;
    let only_low_res = process_multiband_dynamics(&input, SR, 2, &only_low_mono).unwrap();
    let sr_10k_after_low_mono = side_ratio(&only_low_res.samples, 10_000.0);
    assert!(
        (sr_10k_after_low_mono - sr_10k_unity).abs() < 0.01,
        "Band 0 mono-ize must not affect 10 kHz"
    );

    // Solo / mute / bypass precedence (any_solo includes mute&&solo band, mute wins)
    let mut mute_solo_cfg = MultibandDynamicsConfig::default();
    mute_solo_cfg.bands[0].solo = true;
    mute_solo_cfg.bands[0].mute = true;
    let mute_solo_res = process_multiband_dynamics(&input, SR, 2, &mute_solo_cfg).unwrap();
    assert!(
        mute_solo_res.samples.iter().all(|&s| s == 0.0),
        "mute&&solo on band 0 with no other solo must silence all bands"
    );
    for (idx, b) in mute_solo_res.report.bands.iter().enumerate() {
        assert_eq!(b.peak_gain_reduction_db, 0.0, "band {idx} gr");
        assert_eq!(b.rms_out_dbfs, -120.0, "band {idx} rms_out");
        assert_eq!(b.stereo_correlation, 0.0, "band {idx} corr");
    }

    // Bypass skips compression & makeup while still applying stereo_width
    let mut bypass_cfg = MultibandDynamicsConfig::default();
    bypass_cfg.bands[0] = BandDynamicsConfig {
        threshold_db: -40.0,
        ratio: 10.0,
        makeup_gain_db: 6.0,
        stereo_width: 0.0,
        bypass: true,
        solo: true,
        ..BandDynamicsConfig::default()
    };
    let bypass_res = process_multiband_dynamics(&input, SR, 2, &bypass_cfg).unwrap();
    assert_eq!(bypass_res.report.bands[0].peak_gain_reduction_db, 0.0);
    assert!(bypass_res.report.bands[0].stereo_correlation >= 0.999);
    assert!(
        (bypass_res.report.bands[0].rms_out_dbfs - bypass_res.report.bands[0].rms_in_dbfs).abs()
            < 2.0,
        "bypass must keep unity gain (no compression/makeup)"
    );

    // C¹ soft-knee continuity check around threshold ± half_knee (knee = 12 dB -> -26 and -14 dB)
    let threshold = -20.0;
    let ratio = 8.0;
    let knee = 12.0;
    let eps = 1e-4;
    for &edge in &[threshold - knee * 0.5, threshold + knee * 0.5] {
        let gm = compute_soft_knee_gain_reduction_db(edge - eps, threshold, ratio, knee).unwrap();
        let g0 = compute_soft_knee_gain_reduction_db(edge, threshold, ratio, knee).unwrap();
        let gp = compute_soft_knee_gain_reduction_db(edge + eps, threshold, ratio, knee).unwrap();
        let left_slope = (g0 - gm) / eps;
        let right_slope = (gp - g0) / eps;
        assert!(
            (g0 - gm).abs() < 1e-3 && (gp - g0).abs() < 1e-3,
            "value jump at {edge}"
        );
        assert!(
            (right_slope - left_slope).abs() < 1e-2,
            "slope discontinuity at {edge}: left={left_slope}, right={right_slope}"
        );
    }

    // Pure solo check: non-soloed bands must report zero output, -120 dBFS, and 0.0 correlation
    for (idx, b) in solo_l_res.report.bands.iter().enumerate() {
        if idx != 0 {
            assert_eq!(b.peak_gain_reduction_db, 0.0, "non-solo band {idx} gr");
            assert_eq!(b.rms_out_dbfs, -120.0, "non-solo band {idx} rms_out");
            assert_eq!(b.stereo_correlation, 0.0, "non-solo band {idx} corr");
        }
    }

    // dry_wet_mix = 0.0 exact bit-pass-through and dry-consistent band telemetry
    let mut mix0_cfg = MultibandDynamicsConfig::default();
    mix0_cfg.bands[0].threshold_db = -40.0;
    mix0_cfg.bands[0].ratio = 10.0;
    mix0_cfg.dry_wet_mix = 0.0;
    let mix0_res = process_multiband_dynamics(&input, SR, 2, &mix0_cfg).unwrap();
    for (a, b) in input.iter().zip(mix0_res.samples.iter()) {
        assert_eq!(
            a.to_bits(),
            b.to_bits(),
            "dry_wet_mix=0.0 must be bit-exact dry"
        );
    }
    for (idx, b) in mix0_res.report.bands.iter().enumerate() {
        assert_eq!(b.peak_gain_reduction_db, 0.0, "mix=0.0 band {idx} gr");
        assert_eq!(
            b.rms_out_dbfs, b.rms_in_dbfs,
            "mix=0.0 band {idx} rms parity"
        );
    }

    // dry_wet_mix = 0.5 phase-aligned flatness at crossover points 120 / 1200 / 6000 Hz
    let mix05_flat_cfg = MultibandDynamicsConfig {
        dry_wet_mix: 0.5,
        ..MultibandDynamicsConfig::default()
    };
    for &fc in &[120.0, 1200.0, 6000.0] {
        let tone = gen_stereo_sine(frames, SR, fc, 0.5, 0.5);
        let res = process_multiband_dynamics(&tone, SR, 2, &mix05_flat_cfg).unwrap();
        let diff_db = linear_to_db(
            rms_stereo_slice(&res.samples, warmup, frames)
                / rms_stereo_slice(&tone, warmup, frames),
        );
        println!("S3 mix=0.5 phase-aligned @ {fc:>6.1} Hz: diff={diff_db:+.6} dB");
        assert!(
            diff_db.abs() <= 0.15,
            "mix=0.5 comb filtering detected @ {fc} Hz: {diff_db:+.6} dB"
        );
    }

    // dry_wet_mix = 0.5 parallel compression lies strictly between mix=0.0 and mix=1.0
    let low_tone = gen_stereo_sine(frames, SR, 60.0, 0.7, 0.7);
    let mut comp_cfg = MultibandDynamicsConfig::default();
    comp_cfg.bands[0] = BandDynamicsConfig {
        threshold_db: -24.0,
        ratio: 8.0,
        knee_db: 0.0,
        attack_ms: 2.0,
        release_ms: 80.0,
        ..BandDynamicsConfig::default()
    };
    comp_cfg.dry_wet_mix = 1.0;
    let rms_wet = rms_stereo_slice(
        &process_multiband_dynamics(&low_tone, SR, 2, &comp_cfg)
            .unwrap()
            .samples,
        warmup,
        frames,
    );
    comp_cfg.dry_wet_mix = 0.5;
    let rms_half = rms_stereo_slice(
        &process_multiband_dynamics(&low_tone, SR, 2, &comp_cfg)
            .unwrap()
            .samples,
        warmup,
        frames,
    );
    let rms_dry = rms_stereo_slice(&low_tone, warmup, frames);
    println!("S3 parallel comp RMS: wet={rms_wet:.4} < half={rms_half:.4} < dry={rms_dry:.4}");
    assert!(rms_wet < rms_half && rms_half < rms_dry);
}

#[test]
fn s4_ceiling_limiter_mono_input_and_attack_release() {
    let frames = (SR as usize) / 4;
    let hot = gen_stereo_sine(frames, SR, 440.0, 0.95, 0.95);

    for ceiling in [0.3_f64, 0.5_f64] {
        let cfg = MultibandDynamicsConfig {
            output_ceiling_linear: Some(ceiling),
            ..MultibandDynamicsConfig::default()
        };
        let res = process_multiband_dynamics(&hot, SR, 2, &cfg).unwrap();
        assert!(
            res.report.limiter_engaged,
            "limiter should engage for ceiling={ceiling}"
        );
        assert!(
            res.report.peak_linear >= ceiling * 0.95,
            "peak_linear ({}) too low for ceiling={ceiling}",
            res.report.peak_linear
        );
        for &s in &res.samples {
            assert!(s.is_finite());
            assert!(
                f64::from(s).abs() <= ceiling,
                "sample {s} exceeded ceiling {ceiling} strictly"
            );
        }
        println!(
            "S4 ceiling={ceiling}: peak_linear={:.9} (<= ceiling={}), engaged={}",
            res.report.peak_linear,
            res.report.peak_linear <= ceiling,
            res.report.limiter_engaged
        );
    }

    // Below-ceiling input must report limiter_engaged == false
    let quiet = gen_stereo_sine(frames, SR, 440.0, 0.2, 0.2);
    let quiet_cfg = MultibandDynamicsConfig {
        output_ceiling_linear: Some(0.5),
        ..MultibandDynamicsConfig::default()
    };
    let quiet_res = process_multiband_dynamics(&quiet, SR, 2, &quiet_cfg).unwrap();
    assert!(!quiet_res.report.limiter_engaged);

    // Mono input with stereo_width=1.8 -> pass-through, correlation == 1.0 on active bands
    let sr = f64::from(SR);
    let mono_in: Vec<f32> = (0..frames)
        .map(|i| (0.4 * (2.0 * PI * 400.0 * i as f64 / sr).sin()) as f32)
        .collect();
    let mut mono_cfg = MultibandDynamicsConfig::default();
    mono_cfg.bands[1].stereo_width = 1.8;
    let mono_res = process_multiband_dynamics(&mono_in, SR, 1, &mono_cfg).unwrap();
    assert_eq!(mono_res.report.channels, 1);
    assert_eq!(mono_res.report.bands[1].stereo_correlation, 1.0);
    assert!(
        (mono_res.report.output_rms_dbfs - mono_res.report.input_rms_dbfs).abs() < 0.2,
        "mono input must pass through M/S imager without gain distortion"
    );

    // Step response: silence 50 ms -> -3 dBFS 150 ms -> -30 dBFS 250 ms (1000 Hz, Band 1)
    let f_sil = (SR as usize) * 50 / 1000;
    let f_loud = (SR as usize) * 150 / 1000;
    let f_tail = (SR as usize) * 250 / 1000;
    let total = f_sil + f_loud + f_tail;
    let amp_loud = db_to_linear(-3.0);
    let amp_tail = db_to_linear(-30.0);
    let mut step_in = Vec::with_capacity(total);
    for i in 0..total {
        let amp = if i < f_sil {
            0.0
        } else if i < f_sil + f_loud {
            amp_loud
        } else {
            amp_tail
        };
        step_in.push((amp * (2.0 * PI * 1000.0 * i as f64 / sr).sin()) as f32);
    }

    let mut fast_cfg = MultibandDynamicsConfig::default();
    fast_cfg.bands[1] = BandDynamicsConfig {
        threshold_db: -24.0,
        ratio: 8.0,
        knee_db: 0.0,
        attack_ms: 1.0,
        release_ms: 30.0,
        ..BandDynamicsConfig::default()
    };
    let mut slow_cfg = fast_cfg.clone();
    slow_cfg.bands[1].attack_ms = 80.0;

    let fast_res = process_multiband_dynamics(&step_in, SR, 1, &fast_cfg).unwrap();
    let slow_res = process_multiband_dynamics(&step_in, SR, 1, &slow_cfg).unwrap();

    let tr_start = f_sil + (SR as usize) * 5 / 1000;
    let tr_end = f_sil + (SR as usize) * 15 / 1000;
    let fast_tr_rms = rms_mono_slice(&fast_res.samples, tr_start, tr_end);
    let slow_tr_rms = rms_mono_slice(&slow_res.samples, tr_start, tr_end);
    let attack_diff_db = linear_to_db(slow_tr_rms / fast_tr_rms);

    // Release recovery: compare gain ratio (out / in) just before drop vs 150..250 ms after drop
    let pre_drop_start = f_sil + f_loud - (SR as usize) * 10 / 1000;
    let pre_drop_end = f_sil + f_loud;
    let rel_start = f_sil + f_loud + (SR as usize) * 150 / 1000;
    let rel_end = total;
    let pre_gain_db = linear_to_db(
        rms_mono_slice(&fast_res.samples, pre_drop_start, pre_drop_end)
            / rms_mono_slice(&step_in, pre_drop_start, pre_drop_end),
    );
    let rel_gain_db = linear_to_db(
        rms_mono_slice(&fast_res.samples, rel_start, rel_end)
            / rms_mono_slice(&step_in, rel_start, rel_end),
    );
    let recovery_db = rel_gain_db - pre_gain_db;

    println!(
        "S4 step response: attack_diff={attack_diff_db:.3} dB (>3 dB), release_recovery={recovery_db:.3} dB (>3 dB)"
    );
    assert!(
        attack_diff_db > 3.0,
        "expected fast vs slow attack diff > 3 dB, got {attack_diff_db:.3}"
    );
    assert!(
        recovery_db > 3.0,
        "expected release recovery > 3 dB, got {recovery_db:.3}"
    );
}

#[test]
fn s5_boundaries_invalid_inputs_oom_budget_and_determinism() {
    let valid_cfg = MultibandDynamicsConfig::default();

    // Sample rate boundaries (8_000 and 192_000 accepted; 7_999 and 192_001 rejected)
    let low_sr_cfg = MultibandDynamicsConfig {
        crossover_hz: [120.0, 800.0, 2400.0],
        ..MultibandDynamicsConfig::default()
    };
    assert!(process_multiband_dynamics(&[0.1_f32; 16], 8_000, 1, &low_sr_cfg).is_ok());
    assert!(process_multiband_dynamics(&[0.1_f32; 16], 192_000, 1, &valid_cfg).is_ok());
    assert!(process_multiband_dynamics(&[0.1_f32; 16], 7_999, 1, &low_sr_cfg).is_err());
    assert!(process_multiband_dynamics(&[0.1_f32; 16], 192_001, 1, &valid_cfg).is_err());

    // Channel count and buffer shape errors
    assert!(process_multiband_dynamics(&[0.1_f32; 4], SR, 0, &valid_cfg).is_err());
    assert!(process_multiband_dynamics(&[0.1_f32; 6], SR, 3, &valid_cfg).is_err());
    assert!(process_multiband_dynamics(&[], SR, 2, &valid_cfg).is_err());
    assert!(process_multiband_dynamics(&[0.1_f32; 3], SR, 2, &valid_cfg).is_err());

    // Invalid crossovers
    let bad_crossovers = [
        [20.0, 1200.0, 6000.0],     // f0 <= 20
        [1200.0, 120.0, 6000.0],    // reversed
        [120.0, 120.0, 6000.0],     // duplicate
        [120.0, 160.0, 6000.0],     // separation < 50 Hz
        [120.0, 1200.0, 22_000.0],  // >= 0.45 * 48_000
        [f64::NAN, 1200.0, 6000.0], // NaN
        [120.0, -f64::NAN, 6000.0], // -NaN
        [120.0, 1200.0, f64::INFINITY],
    ];
    for xo in bad_crossovers {
        assert!(
            LinkwitzRiley4BandSplitter::new(SR, xo).is_err(),
            "crossover {xo:?} should be rejected"
        );
    }

    // Non-finite samples (NaN, -NaN, +Inf, -Inf)
    let neg_nan = f32::from_bits(0xFFC0_0000);
    for bad in [f32::NAN, neg_nan, f32::INFINITY, f32::NEG_INFINITY] {
        assert!(process_multiband_dynamics(&[0.1, bad], SR, 2, &valid_cfg).is_err());
    }

    // Non-finite / out-of-range parameters
    let mut bad_cfg = valid_cfg.clone();
    bad_cfg.bands[0].threshold_db = f64::NAN;
    assert!(process_multiband_dynamics(&[0.1; 4], SR, 2, &bad_cfg).is_err());
    let mut bad_ceil = valid_cfg.clone();
    bad_ceil.output_ceiling_linear = Some(0.0);
    assert!(process_multiband_dynamics(&[0.1; 4], SR, 2, &bad_ceil).is_err());
    bad_ceil.output_ceiling_linear = Some(1.1);
    assert!(process_multiband_dynamics(&[0.1; 4], SR, 2, &bad_ceil).is_err());
    bad_ceil.output_ceiling_linear = Some(-f64::NAN);
    assert!(process_multiband_dynamics(&[0.1; 4], SR, 2, &bad_ceil).is_err());

    // Silence including -0.0 -> all output +0.0 (to_bits() == 0)
    let silence_in = [0.0_f32, -0.0_f32, -0.0_f32, 0.0_f32];
    let silence_res = process_multiband_dynamics(&silence_in, SR, 2, &valid_cfg).unwrap();
    assert!(silence_res.samples.iter().all(|&s| s.to_bits() == 0));
    assert_eq!(silence_res.report.peak_linear.to_bits(), 0);

    // 1-frame short input
    let one_frame = process_multiband_dynamics(&[0.25_f32, -0.25_f32], SR, 2, &valid_cfg).unwrap();
    assert_eq!(one_frame.report.output_frames, 1);
    assert!(one_frame.samples.iter().all(|s| s.is_finite()));

    // OOM sample budget pre-rejection (checked_mul overflow & over-budget)
    assert!(validate_multiband_budget(usize::MAX, 2).is_err());
    assert!(validate_multiband_budget(MAX_MULTIBAND_INPUT_SAMPLES / 2 + 1, 2).is_err());
    assert!(validate_multiband_budget(MAX_MULTIBAND_INPUT_SAMPLES / 2, 2).is_ok());

    // Bit-exact determinism across two identical runs
    let det_in = gen_stereo_sine(4096, SR, 330.0, 0.6, 0.25);
    let mut det_cfg = MultibandDynamicsConfig::default();
    det_cfg.bands[0].threshold_db = -18.0;
    det_cfg.bands[0].ratio = 4.0;
    det_cfg.bands[0].stereo_width = 0.2;
    det_cfg.bands[3].stereo_width = 1.6;
    det_cfg.dry_wet_mix = 0.7;
    det_cfg.output_ceiling_linear = Some(0.45);
    let r1 = process_multiband_dynamics(&det_in, SR, 2, &det_cfg).unwrap();
    let r2 = process_multiband_dynamics(&det_in, SR, 2, &det_cfg).unwrap();
    assert_eq!(r1.report, r2.report);
    for (a, b) in r1.samples.iter().zip(r2.samples.iter()) {
        assert_eq!(a.to_bits(), b.to_bits(), "output must be bit-deterministic");
    }
    println!(
        "S5 passed: boundaries, OOM guard, -0.0 silence (+0.0 bits), 1-frame, bit-exact determinism ({} samples)",
        r1.samples.len()
    );
}
