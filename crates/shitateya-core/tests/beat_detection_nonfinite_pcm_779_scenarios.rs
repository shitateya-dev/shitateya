use std::f64::consts::PI;

use shitateya_core::features::timeline::domain::{
    estimate_beats_from_mono_pcm, BeatDetectionOptions,
};

const SAMPLE_RATE: u32 = 22_050;

/// Synthesizes a clean 120 BPM percussive pulse track with accented downbeats on beat 1 of each bar.
fn synthesize_clean_120bpm_track(duration_sec: f64) -> Vec<f32> {
    let total_samples = (duration_sec * f64::from(SAMPLE_RATE)).round() as usize;
    let mut samples = vec![0.0_f32; total_samples];
    let beat_sec = 0.5_f64;
    let mut beat_idx = 0usize;

    loop {
        let start_sec = 0.10 + beat_idx as f64 * beat_sec;
        if start_sec >= duration_sec - 0.05 {
            break;
        }
        let start_sample = (start_sec * f64::from(SAMPLE_RATE)).round() as usize;
        let is_downbeat = beat_idx.is_multiple_of(4);
        let amp = if is_downbeat { 0.95_f64 } else { 0.65_f64 };
        let len = (0.12 * f64::from(SAMPLE_RATE)) as usize;
        let mut phase = 0.0_f64;

        for offset in 0..len {
            let idx = start_sample + offset;
            if idx >= total_samples {
                break;
            }
            let t = offset as f64 / f64::from(SAMPLE_RATE);
            let freq = if is_downbeat {
                55.0 + 110.0 * (-t * 32.0).exp()
            } else {
                95.0 + 180.0 * (-t * 36.0).exp()
            };
            phase += 2.0 * PI * freq / f64::from(SAMPLE_RATE);
            let env = (-t * 22.0).exp();
            let click = (-t * 200.0).exp() * (2.0 * PI * 1_600.0 * t).sin() * 0.25;
            samples[idx] += (amp * (phase.sin() * env + click)) as f32;
        }
        beat_idx += 1;
    }

    samples
}

fn assert_all_finite_output(bpm: f64, label: &str) {
    assert!(
        bpm.is_finite(),
        "{label}: estimated_bpm must be finite (got {bpm})"
    );
}

#[test]
fn beat_detection_survives_nan_and_infinity_samples_without_poisoning() {
    let options = BeatDetectionOptions::default();
    let clean_pcm = synthesize_clean_120bpm_track(8.0);

    // 1. Clean baseline
    let baseline =
        estimate_beats_from_mono_pcm("clean_120bpm.wav", &clean_pcm, SAMPLE_RATE, &options)
            .expect("baseline beat detection succeeds");
    assert_all_finite_output(baseline.estimated_bpm, "baseline");
    assert!(
        (baseline.estimated_bpm - 120.0).abs() <= 2.0,
        "expected ~120 BPM baseline, got {}",
        baseline.estimated_bpm
    );
    assert!(
        baseline.beat_times_ms.len() >= 12 && !baseline.downbeat_times_ms.is_empty(),
        "expected full beat/downbeat grid on baseline, got {} beats / {} downbeats",
        baseline.beat_times_ms.len(),
        baseline.downbeat_times_ms.len()
    );
    println!(
        "CLEAN bpm={:.3} beats={} downbeats={} first_ms={:?}",
        baseline.estimated_bpm,
        baseline.beat_times_ms.len(),
        baseline.downbeat_times_ms.len(),
        baseline.beat_times_ms.first().copied()
    );

    // 2. Sparse NaN samples (on Beat 1 downbeat, mid-song, and late-song)
    let mut nan_pcm = clean_pcm.clone();
    for &idx in &[2_205usize, 88_200, 150_000] {
        nan_pcm[idx] = f32::NAN;
    }
    let nan_res = estimate_beats_from_mono_pcm("nan_120bpm.wav", &nan_pcm, SAMPLE_RATE, &options)
        .expect("nan-corrupted beat detection succeeds");
    let nan_first_beat = nan_res.beat_times_ms.first().copied();
    let nan_max_shift_ms = baseline
        .beat_times_ms
        .iter()
        .zip(nan_res.beat_times_ms.iter())
        .map(|(&a, &b)| a.abs_diff(b))
        .max();
    println!(
        "NAN   bpm={:.3} beats={} downbeats={} first_ms={:?} max_shift_ms={:?}",
        nan_res.estimated_bpm,
        nan_res.beat_times_ms.len(),
        nan_res.downbeat_times_ms.len(),
        nan_first_beat,
        nan_max_shift_ms
    );

    // 3. Sparse +Inf and -Inf samples
    let mut inf_pcm = clean_pcm.clone();
    inf_pcm[250] = f32::INFINITY;
    inf_pcm[90_000] = f32::NEG_INFINITY;
    let inf_res = estimate_beats_from_mono_pcm("inf_120bpm.wav", &inf_pcm, SAMPLE_RATE, &options)
        .expect("inf-corrupted beat detection succeeds");
    let inf_first_beat = inf_res.beat_times_ms.first().copied();
    let inf_max_shift_ms = baseline
        .beat_times_ms
        .iter()
        .zip(inf_res.beat_times_ms.iter())
        .map(|(&a, &b)| a.abs_diff(b))
        .max();
    println!(
        "INF   bpm={:.3} beats={} downbeats={} first_ms={:?} max_shift_ms={:?}",
        inf_res.estimated_bpm,
        inf_res.beat_times_ms.len(),
        inf_res.downbeat_times_ms.len(),
        inf_first_beat,
        inf_max_shift_ms
    );

    // 4. All non-finite buffer returns clean empty result
    let all_bad = vec![f32::NAN, f32::INFINITY, f32::NEG_INFINITY, f32::NAN];
    let bad_res = estimate_beats_from_mono_pcm("all_bad.wav", &all_bad, SAMPLE_RATE, &options)
        .expect("all-nonfinite buffer succeeds safely");
    println!(
        "BAD   bpm={:.3} beats={} downbeats={}",
        bad_res.estimated_bpm,
        bad_res.beat_times_ms.len(),
        bad_res.downbeat_times_ms.len()
    );

    assert_all_finite_output(nan_res.estimated_bpm, "nan");
    assert!(
        (nan_res.estimated_bpm - baseline.estimated_bpm).abs() <= 0.5,
        "NaN sample must not drift BPM: baseline={}, got={}",
        baseline.estimated_bpm,
        nan_res.estimated_bpm
    );
    assert!(
        nan_res
            .beat_times_ms
            .len()
            .abs_diff(baseline.beat_times_ms.len())
            <= 1,
        "NaN sample must not wipe out beats: baseline={}, got={}",
        baseline.beat_times_ms.len(),
        nan_res.beat_times_ms.len()
    );
    assert!(
        nan_res
            .downbeat_times_ms
            .len()
            .abs_diff(baseline.downbeat_times_ms.len())
            <= 1,
        "NaN sample must preserve downbeats: baseline={}, got={}",
        baseline.downbeat_times_ms.len(),
        nan_res.downbeat_times_ms.len()
    );

    assert_all_finite_output(inf_res.estimated_bpm, "inf");
    assert!(
        (inf_res.estimated_bpm - baseline.estimated_bpm).abs() <= 0.5,
        "Inf sample must not collapse BPM: baseline={}, got={}",
        baseline.estimated_bpm,
        inf_res.estimated_bpm
    );
    assert!(
        inf_res
            .beat_times_ms
            .len()
            .abs_diff(baseline.beat_times_ms.len())
            <= 1,
        "Inf sample must not wipe out beats: baseline={}, got={}",
        baseline.beat_times_ms.len(),
        inf_res.beat_times_ms.len()
    );
    assert!(
        inf_res
            .downbeat_times_ms
            .len()
            .abs_diff(baseline.downbeat_times_ms.len())
            <= 1,
        "Inf sample must preserve downbeats: baseline={}, got={}",
        baseline.downbeat_times_ms.len(),
        inf_res.downbeat_times_ms.len()
    );

    assert_eq!(bad_res.estimated_bpm, 0.0);
    assert!(bad_res.beat_times_ms.is_empty());
    assert!(bad_res.downbeat_times_ms.is_empty());
    assert!(bad_res.beat_positions_in_bar.is_empty());
    assert!(bad_res.bar_numbers.is_empty());

    // 5. Clean baseline re-run deterministic equality
    let baseline_again =
        estimate_beats_from_mono_pcm("clean_120bpm.wav", &clean_pcm, SAMPLE_RATE, &options)
            .expect("baseline re-run succeeds");
    assert_eq!(baseline, baseline_again);
}
