use std::f64::consts::{FRAC_1_SQRT_2, PI};

use shitateya_core::features::audio_dsp::domain::{
    compute_speaker_gains, evaluate_trajectory, folddown_to_stereo_and_mono,
    render_binaural_spatial, render_spatial_surround, validate_spatial_budget,
    SpatialChannelLayout, SpatialPannerConfig, SpatialPosition, SpatialTrajectory,
    MAX_SPATIAL_OUTPUT_SAMPLES,
};

const SR: u32 = 48_000;

fn assert_no_neg_zero_f32(samples: &[f32], label: &str) {
    let neg_zero_bits = (-0.0_f32).to_bits();
    for (idx, &s) in samples.iter().enumerate() {
        assert!(
            s.is_finite(),
            "{label}: non-finite sample at index {idx}: {s}"
        );
        assert_ne!(
            s.to_bits(),
            neg_zero_bits,
            "{label}: -0.0 sample at index {idx}"
        );
    }
}

fn assert_no_neg_zero_f64(value: f64, label: &str) {
    assert!(value.is_finite(), "{label}: non-finite metric {value}");
    assert_ne!(
        value.to_bits(),
        (-0.0_f64).to_bits(),
        "{label}: -0.0 metric"
    );
}

fn sine_mono(freq_hz: f64, duration_sec: f64, amp: f64, sr: u32) -> Vec<f32> {
    let frames = (duration_sec * f64::from(sr)).round() as usize;
    (0..frames)
        .map(|i| {
            let t = i as f64 / f64::from(sr);
            (amp * (2.0 * PI * freq_hz * t).sin()) as f32
        })
        .collect()
}

fn channel_rms(interleaved: &[f32], channels: usize, ch: usize, skip_frames: usize) -> f64 {
    let frames = interleaved.len() / channels;
    assert!(skip_frames < frames);
    let mut sum_sq = 0.0_f64;
    let mut count = 0usize;
    for frame in interleaved.chunks_exact(channels).skip(skip_frames) {
        let s = f64::from(frame[ch]);
        sum_sq += s * s;
        count += 1;
    }
    (sum_sq / count as f64).sqrt()
}

fn energy_sum_main(gains: &[f64], layout: SpatialChannelLayout) -> f64 {
    let lfe = layout.lfe_channel_index();
    gains
        .iter()
        .enumerate()
        .filter(|(idx, _)| Some(*idx) != lfe)
        .map(|(_, g)| g * g)
        .sum()
}

fn side_energy(gains: &[f64], indices: &[usize]) -> f64 {
    indices.iter().map(|&idx| gains[idx] * gains[idx]).sum()
}

fn db_diff(rms_out: f64, rms_ref: f64) -> f64 {
    20.0 * (rms_out.max(1e-12) / rms_ref.max(1e-12)).log10()
}

#[test]
fn s1_energy_conservation_and_axis_monotonicity() {
    let layouts = [
        SpatialChannelLayout::Stereo2_0,
        SpatialChannelLayout::Surround5_1,
        SpatialChannelLayout::Atmos7_1_4,
    ];
    let trajectories = [
        SpatialTrajectory::StaticPoint,
        SpatialTrajectory::Orbit360,
        SpatialTrajectory::FlybyFrontToRear,
        SpatialTrajectory::LrPendulum,
        SpatialTrajectory::HeightRise,
    ];

    let mut max_energy_err = 0.0_f64;
    for &layout in &layouts {
        for &pan_x in &[-1.0, -0.5, 0.0, 0.5, 1.0] {
            for &pan_y in &[-1.0, 0.0, 1.0] {
                for &elevation_z in &[0.0, 0.5, 1.0] {
                    for &spread in &[0.0, 0.5, 1.0] {
                        for &div in &[0.0, 0.5, 1.0] {
                            let cfg = SpatialPannerConfig {
                                layout,
                                pan_x,
                                pan_y,
                                elevation_z,
                                spread,
                                center_divergence: div,
                                ..Default::default()
                            };
                            for &traj in &trajectories {
                                for &phase in &[0.0, 0.25, 0.5, 0.75, 1.0] {
                                    let pos = evaluate_trajectory(
                                        traj,
                                        cfg.pan_x,
                                        cfg.pan_y,
                                        cfg.elevation_z,
                                        phase,
                                    )
                                    .unwrap();
                                    let gains = compute_speaker_gains(&cfg, pos).unwrap();
                                    assert_eq!(gains.len(), layout.channel_count());
                                    if let Some(lfe) = layout.lfe_channel_index() {
                                        assert_eq!(gains[lfe].to_bits(), 0);
                                    }
                                    let e = energy_sum_main(&gains, layout);
                                    let err = (e - 1.0).abs();
                                    if err > max_energy_err {
                                        max_energy_err = err;
                                    }
                                    assert!(
                                        err <= 1e-6,
                                        "energy conservation failed for {layout:?}/{traj:?} phase={phase}: {e}"
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    println!("[S1] max main speaker energy error = {max_energy_err:.3e}");

    // Left-to-right monotonicity across center_divergence = 0.0 / 0.5 / 1.0.
    for &layout in &layouts {
        let (l_idx, r_idx): (&[usize], &[usize]) = match layout {
            SpatialChannelLayout::Stereo2_0 => (&[0], &[1]),
            SpatialChannelLayout::Surround5_1 => (&[0, 4], &[1, 5]),
            SpatialChannelLayout::Atmos7_1_4 => (&[0, 4, 6, 8, 10], &[1, 5, 7, 9, 11]),
        };
        let divs: &[f64] = if layout == SpatialChannelLayout::Stereo2_0 {
            &[1.0]
        } else {
            &[0.0, 0.5, 1.0]
        };
        for &div in divs {
            let mut prev_l = f64::INFINITY;
            let mut prev_r = -1.0_f64;
            for &x in &[-1.0, -0.5, 0.0, 0.5, 1.0] {
                let cfg = SpatialPannerConfig {
                    layout,
                    pan_x: x,
                    pan_y: 1.0,
                    elevation_z: 0.0,
                    spread: 0.0,
                    center_divergence: div,
                    ..Default::default()
                };
                let g = compute_speaker_gains(
                    &cfg,
                    SpatialPosition {
                        pan_x: x,
                        pan_y: 1.0,
                        elevation_z: 0.0,
                    },
                )
                .unwrap();
                let el = side_energy(&g, l_idx);
                let er = side_energy(&g, r_idx);
                assert!(
                    el <= prev_l + 1e-12,
                    "L energy not non-increasing: {layout:?} div={div} x={x}: {el} > {prev_l}"
                );
                assert!(
                    er + 1e-12 >= prev_r,
                    "R energy not non-decreasing: {layout:?} div={div} x={x}: {er} < {prev_r}"
                );
                prev_l = el;
                prev_r = er;
            }
        }
    }

    // Real-waveform RMS confirmation for L/R pan_x on Stereo 2.0, Surround 5.1, and Atmos 7.1.4.
    let probe = sine_mono(1_000.0, 0.05, 0.5, SR);
    for &(layout, div, l_ch, r_ch) in &[
        (SpatialChannelLayout::Stereo2_0, 1.0, 0usize, 1usize),
        (SpatialChannelLayout::Surround5_1, 0.0, 0usize, 1usize),
        (SpatialChannelLayout::Atmos7_1_4, 0.0, 0usize, 1usize),
    ] {
        let chs = layout.channel_count();
        let mut prev_rms_l = f64::INFINITY;
        let mut prev_rms_r = -1.0_f64;
        for &x in &[-1.0, 0.0, 1.0] {
            let cfg = SpatialPannerConfig {
                layout,
                pan_x: x,
                pan_y: 1.0,
                center_divergence: div,
                ..Default::default()
            };
            let res = render_spatial_surround(&probe, SR, &cfg).unwrap();
            let rl = channel_rms(&res.samples, chs, l_ch, 0);
            let rr = channel_rms(&res.samples, chs, r_ch, 0);
            assert!(
                rl <= prev_rms_l + 1e-12,
                "RMS L not non-increasing for {layout:?} x={x}: {rl} > {prev_rms_l}"
            );
            assert!(
                rr + 1e-12 >= prev_rms_r,
                "RMS R not non-decreasing for {layout:?} x={x}: {rr} < {prev_rms_r}"
            );
            if layout == SpatialChannelLayout::Stereo2_0 {
                assert!(rl < prev_rms_l);
                assert!(rr > prev_rms_r);
            }
            prev_rms_l = rl;
            prev_rms_r = rr;
        }
    }

    // Front-back pan_y monotonicity on 5.1 / 7.1.4 and invariance on 2.0.
    for &layout in &[
        SpatialChannelLayout::Surround5_1,
        SpatialChannelLayout::Atmos7_1_4,
    ] {
        let front_idx = &[0, 1, 2];
        let rear_idx: &[usize] = match layout {
            SpatialChannelLayout::Surround5_1 => &[4, 5],
            SpatialChannelLayout::Atmos7_1_4 => &[6, 7],
            SpatialChannelLayout::Stereo2_0 => unreachable!(),
        };
        let mut prev_front = -1.0_f64;
        let mut prev_rear = f64::INFINITY;
        for &y in &[-1.0, 0.0, 1.0] {
            let cfg = SpatialPannerConfig {
                layout,
                pan_x: 0.0,
                pan_y: y,
                elevation_z: 0.0,
                spread: 0.0,
                center_divergence: 1.0,
                ..Default::default()
            };
            let g = compute_speaker_gains(
                &cfg,
                SpatialPosition {
                    pan_x: 0.0,
                    pan_y: y,
                    elevation_z: 0.0,
                },
            )
            .unwrap();
            let ef = side_energy(&g, front_idx);
            let er = side_energy(&g, rear_idx);
            assert!(
                ef + 1e-12 >= prev_front,
                "front energy failed for {layout:?} y={y}"
            );
            assert!(
                er <= prev_rear + 1e-12,
                "rear energy failed for {layout:?} y={y}"
            );
            if layout == SpatialChannelLayout::Atmos7_1_4 && y == 0.0 {
                let e_side = side_energy(&g, &[4, 5]);
                assert!(
                    (e_side - 1.0).abs() <= 1e-12,
                    "7.1.4 y=0 side focus expected 1.0, got {e_side}"
                );
            }
            prev_front = ef;
            prev_rear = er;
        }
    }
    let st_y0 = compute_speaker_gains(
        &SpatialPannerConfig {
            layout: SpatialChannelLayout::Stereo2_0,
            pan_x: 0.0,
            pan_y: -1.0,
            ..Default::default()
        },
        SpatialPosition {
            pan_x: 0.0,
            pan_y: -1.0,
            elevation_z: 0.0,
        },
    )
    .unwrap();
    assert!((energy_sum_main(&st_y0, SpatialChannelLayout::Stereo2_0) - 1.0).abs() <= 1e-12);

    // Atmos 7.1.4 elevation_z: 0.0 -> 0.5 -> 1.0 moves total ceiling energy 0.0 -> 0.5 -> 1.0.
    let mut ceiling_energies = Vec::new();
    for &z in &[0.0, 0.5, 1.0] {
        let cfg = SpatialPannerConfig {
            layout: SpatialChannelLayout::Atmos7_1_4,
            pan_x: 0.0,
            pan_y: 1.0,
            elevation_z: z,
            spread: 0.0,
            center_divergence: 1.0,
            ..Default::default()
        };
        let g = compute_speaker_gains(
            &cfg,
            SpatialPosition {
                pan_x: 0.0,
                pan_y: 1.0,
                elevation_z: z,
            },
        )
        .unwrap();
        let e_top = side_energy(&g, &[8, 9, 10, 11]);
        assert!(
            (e_top - z).abs() <= 1e-12,
            "expected ceiling energy {z}, got {e_top}"
        );
        ceiling_energies.push(e_top);
    }
    println!("[S1] Atmos 7.1.4 ceiling energy (z=0/0.5/1) = {ceiling_energies:?}");
    assert!(ceiling_energies[0] < ceiling_energies[1] && ceiling_energies[1] < ceiling_energies[2]);

    // Spread monotonicity from non-uniform corner (pan_x=-1, pan_y=1, z=0).
    for &layout in &layouts {
        let n_main = layout.main_channel_count() as f64;
        let expected_uniform = 1.0 / n_main;
        let mut prev_peak = f64::INFINITY;
        for &spread in &[0.0, 0.5, 1.0] {
            let cfg = SpatialPannerConfig {
                layout,
                pan_x: -1.0,
                pan_y: 1.0,
                elevation_z: 0.0,
                spread,
                center_divergence: 1.0,
                ..Default::default()
            };
            let g = compute_speaker_gains(
                &cfg,
                SpatialPosition {
                    pan_x: -1.0,
                    pan_y: 1.0,
                    elevation_z: 0.0,
                },
            )
            .unwrap();
            let max_e = g
                .iter()
                .enumerate()
                .filter(|(idx, _)| Some(*idx) != layout.lfe_channel_index())
                .map(|(_, v)| v * v)
                .fold(0.0_f64, f64::max);
            assert!(
                max_e < prev_peak,
                "spread max concentration not strictly decreasing for {layout:?}: {max_e} >= {prev_peak}"
            );
            if spread == 1.0 {
                assert!((max_e - expected_uniform).abs() <= 1e-12);
                for (idx, &v) in g.iter().enumerate() {
                    if Some(idx) != layout.lfe_channel_index() {
                        assert!((v * v - expected_uniform).abs() <= 1e-12);
                    }
                }
            }
            prev_peak = max_e;
        }
    }

    // center_divergence: 0.0 -> 0.5 -> 1.0 on both 5.1 and 7.1.4.
    for &layout in &[
        SpatialChannelLayout::Surround5_1,
        SpatialChannelLayout::Atmos7_1_4,
    ] {
        let mut prev_c = f64::INFINITY;
        let mut prev_l = -1.0_f64;
        for &div in &[0.0, 0.5, 1.0] {
            let cfg = SpatialPannerConfig {
                layout,
                pan_x: 0.0,
                pan_y: 1.0,
                elevation_z: 0.0,
                spread: 0.0,
                center_divergence: div,
                ..Default::default()
            };
            let g = compute_speaker_gains(
                &cfg,
                SpatialPosition {
                    pan_x: 0.0,
                    pan_y: 1.0,
                    elevation_z: 0.0,
                },
            )
            .unwrap();
            assert!(g[2] < prev_c, "C gain must decrease with divergence");
            assert!(g[0] > prev_l, "L gain must increase with divergence");
            assert!((g[0] - g[1]).abs() <= 1e-12);
            if div == 0.0 {
                assert!((g[2] - 1.0).abs() <= 1e-12);
                assert!(g[0].abs() <= 1e-12);
            }
            if div == 1.0 {
                assert!(g[2].abs() <= 1e-12);
                assert!((g[0] - FRAC_1_SQRT_2).abs() <= 1e-12);
            }
            prev_c = g[2];
            prev_l = g[0];
        }
    }
}

#[test]
fn s2_five_trajectories_smooth_sample_accurate_and_checkpoints() {
    // Use constant +0.5 input so output samples directly expose per-sample gain smoothness.
    let frames = 12_000usize; // 0.25s @ 48 kHz
    let dc_input = vec![0.5_f32; frames];
    let layout = SpatialChannelLayout::Atmos7_1_4;
    let ch_count = layout.channel_count();

    for &traj in &[
        SpatialTrajectory::StaticPoint,
        SpatialTrajectory::Orbit360,
        SpatialTrajectory::FlybyFrontToRear,
        SpatialTrajectory::LrPendulum,
        SpatialTrajectory::HeightRise,
    ] {
        let cfg = SpatialPannerConfig {
            layout,
            pan_x: 0.25,
            pan_y: 0.5,
            elevation_z: 0.2,
            spread: 0.0,
            center_divergence: 1.0,
            lfe_send_db: -60.0,
            trajectory: traj,
            phase_start: 0.0,
            phase_end: 1.0,
            ..Default::default()
        };
        let res = render_spatial_surround(&dc_input, SR, &cfg).unwrap();
        assert_eq!(res.samples.len(), frames * ch_count);
        assert_no_neg_zero_f32(&res.samples, &format!("S2/{traj:?}"));
        assert_no_neg_zero_f64(res.report.peak_linear, "S2/peak_linear");

        // Adjacent sample gain step must be smooth (<= 0.05).
        let mut max_step = 0.0_f64;
        for pair in res
            .samples
            .chunks_exact(ch_count)
            .collect::<Vec<_>>()
            .windows(2)
        {
            for (&a, &b) in pair[0].iter().zip(pair[1].iter()) {
                let step = (f64::from(b) - f64::from(a)).abs() / 0.5;
                if step > max_step {
                    max_step = step;
                }
            }
        }
        println!("[S2] trajectory={traj:?} max_gain_step={max_step:.6}");
        assert!(
            max_step <= 0.05,
            "trajectory {traj:?} discontinuity: max_gain_step={max_step}"
        );

        // Verify Orbit360 checkpoints from rendered waveform.
        if traj == SpatialTrajectory::Orbit360 {
            let sample_energy = |frame_idx: usize, idxs: &[usize]| -> f64 {
                let frame = &res.samples[frame_idx * ch_count..(frame_idx + 1) * ch_count];
                idxs.iter()
                    .map(|&i| {
                        let g = f64::from(frame[i]) / 0.5;
                        g * g
                    })
                    .sum()
            };
            let f0 = 0;
            let f25 = (frames - 1) / 4;
            let f50 = (frames - 1) / 2;
            let f75 = ((frames - 1) * 3) / 4;
            let f100 = frames - 1;
            let l_all = &[0, 4, 6, 8, 10];
            let r_all = &[1, 5, 7, 9, 11];
            let front_all = &[0, 1, 2, 8, 9];
            let rear_all = &[6, 7, 10, 11];
            assert!(sample_energy(f0, front_all) > sample_energy(f0, rear_all));
            assert!(sample_energy(f25, r_all) > sample_energy(f25, l_all));
            assert!(sample_energy(f50, rear_all) > sample_energy(f50, front_all));
            assert!(sample_energy(f75, l_all) > sample_energy(f75, r_all));
            for ch in 0..ch_count {
                let a = res.samples[f0 * ch_count + ch];
                let b = res.samples[f100 * ch_count + ch];
                assert!(
                    (a - b).abs() <= 1e-6,
                    "Orbit360 not closed at ch {ch}: {a} vs {b}"
                );
            }
        }
        if traj == SpatialTrajectory::FlybyFrontToRear {
            let frame_energy = |fi: usize, idxs: &[usize]| -> f64 {
                let f = &res.samples[fi * ch_count..(fi + 1) * ch_count];
                idxs.iter().map(|&i| (f64::from(f[i]) / 0.5).powi(2)).sum()
            };
            let top_idxs = &[8, 9, 10, 11];
            let front_floor_idxs = &[0, 1, 2];
            let rear_floor_idxs = &[6, 7];
            let f_start = 0;
            let f_mid = (frames - 1) / 2;
            let f_end = frames - 1;
            assert!(frame_energy(f_start, top_idxs) <= 1e-5);
            assert!(frame_energy(f_start, front_floor_idxs) > 0.99);
            assert!(frame_energy(f_start, rear_floor_idxs) <= 1e-5);
            assert!(frame_energy(f_mid, top_idxs) > 0.99);
            assert!(frame_energy(f_end, top_idxs) <= 1e-5);
            assert!(frame_energy(f_end, rear_floor_idxs) > 0.99);
            assert!(frame_energy(f_end, front_floor_idxs) <= 1e-5);
        }
        if traj == SpatialTrajectory::LrPendulum {
            let f0 = &res.samples[0..ch_count];
            let f50 =
                &res.samples[((frames - 1) / 2) * ch_count..((frames - 1) / 2 + 1) * ch_count];
            let f100 = &res.samples[(frames - 1) * ch_count..frames * ch_count];
            let el0: f64 = [0, 4, 6, 8, 10]
                .iter()
                .map(|&i| (f64::from(f0[i]) / 0.5).powi(2))
                .sum();
            let er0: f64 = [1, 5, 7, 9, 11]
                .iter()
                .map(|&i| (f64::from(f0[i]) / 0.5).powi(2))
                .sum();
            let el50: f64 = [0, 4, 6, 8, 10]
                .iter()
                .map(|&i| (f64::from(f50[i]) / 0.5).powi(2))
                .sum();
            let er50: f64 = [1, 5, 7, 9, 11]
                .iter()
                .map(|&i| (f64::from(f50[i]) / 0.5).powi(2))
                .sum();
            assert!(
                el0 > er0 && er0 <= 1e-5,
                "LrPendulum t=0 must be hard left: L={el0}, R={er0}"
            );
            assert!(
                er50 > el50 && el50 <= 1e-5,
                "LrPendulum t=0.5 must be hard right: L={el50}, R={er50}"
            );
            for (a, b) in f0.iter().zip(f100.iter()) {
                assert!((a - b).abs() <= 1e-6);
            }
        }
        if traj == SpatialTrajectory::HeightRise {
            let f0 = &res.samples[0..ch_count];
            let f100 = &res.samples[(frames - 1) * ch_count..frames * ch_count];
            let top0: f64 = [8, 9, 10, 11]
                .iter()
                .map(|&i| (f64::from(f0[i]) / 0.5).powi(2))
                .sum();
            let top1: f64 = [8, 9, 10, 11]
                .iter()
                .map(|&i| (f64::from(f100[i]) / 0.5).powi(2))
                .sum();
            assert!(top0 <= 1e-5);
            assert!((top1 - 1.0).abs() <= 1e-4);
        }
    }
}

#[test]
fn s3_lfe_lr4_120hz_separation_crossover_and_mute() {
    let skip = (0.10 * f64::from(SR)) as usize;
    let s60 = sine_mono(60.0, 0.5, 0.5, SR);
    let s120 = sine_mono(120.0, 0.5, 0.5, SR);
    let s1000 = sine_mono(1_000.0, 0.5, 0.5, SR);
    let in_rms_60 = channel_rms(&s60, 1, 0, skip);
    let in_rms_120 = channel_rms(&s120, 1, 0, skip);
    let in_rms_1000 = channel_rms(&s1000, 1, 0, skip);

    for &layout in &[
        SpatialChannelLayout::Surround5_1,
        SpatialChannelLayout::Atmos7_1_4,
    ] {
        let ch_count = layout.channel_count();
        let lfe_idx = layout.lfe_channel_index().unwrap();
        let cfg = SpatialPannerConfig {
            layout,
            lfe_send_db: 0.0,
            lfe_crossover_hz: 120.0,
            ..Default::default()
        };

        let r60 = render_spatial_surround(&s60, SR, &cfg).unwrap();
        let r120 = render_spatial_surround(&s120, SR, &cfg).unwrap();
        let r1000 = render_spatial_surround(&s1000, SR, &cfg).unwrap();

        let d60 = db_diff(
            channel_rms(&r60.samples, ch_count, lfe_idx, skip),
            in_rms_60,
        );
        let d120 = db_diff(
            channel_rms(&r120.samples, ch_count, lfe_idx, skip),
            in_rms_120,
        );
        let d1000 = db_diff(
            channel_rms(&r1000.samples, ch_count, lfe_idx, skip),
            in_rms_1000,
        );
        println!(
            "[S3] {layout:?} LFE @120Hz: 60Hz={d60:.2}dB, 120Hz={d120:.2}dB, 1kHz={d1000:.2}dB"
        );
        assert!(d60 > -3.0 && d60 < 0.5, "60Hz should pass: {d60}");
        assert!(
            (d120 - (-6.02)).abs() <= 0.5,
            "120Hz LR4 crossover should be -6.02 +/- 0.5 dB: {d120}"
        );
        assert!(d1000 <= -40.0, "1kHz must attenuate >= 40 dB: {d1000}");

        // Variable lfe_crossover_hz check: 40 Hz attenuates 120 Hz strongly, 250 Hz passes it.
        let r120_fc40 = render_spatial_surround(
            &s120,
            SR,
            &SpatialPannerConfig {
                lfe_crossover_hz: 40.0,
                ..cfg.clone()
            },
        )
        .unwrap();
        let r120_fc250 = render_spatial_surround(
            &s120,
            SR,
            &SpatialPannerConfig {
                lfe_crossover_hz: 250.0,
                ..cfg.clone()
            },
        )
        .unwrap();
        let d_fc40 = db_diff(
            channel_rms(&r120_fc40.samples, ch_count, lfe_idx, skip),
            in_rms_120,
        );
        let d_fc250 = db_diff(
            channel_rms(&r120_fc250.samples, ch_count, lfe_idx, skip),
            in_rms_120,
        );
        println!("[S3] {layout:?} 120Hz tone: fc=40Hz->{d_fc40:.2}dB, fc=250Hz->{d_fc250:.2}dB");
        assert!(d_fc40 <= -30.0);
        assert!(d_fc250 > -3.0);

        // Intermediate lfe_send_db attenuation accuracy.
        let base_rms = channel_rms(&r60.samples, ch_count, lfe_idx, skip);
        for &send_db in &[-6.0, -12.0] {
            let r_att = render_spatial_surround(
                &s60,
                SR,
                &SpatialPannerConfig {
                    lfe_send_db: send_db,
                    ..cfg.clone()
                },
            )
            .unwrap();
            let att_db = db_diff(
                channel_rms(&r_att.samples, ch_count, lfe_idx, skip),
                base_rms,
            );
            assert!(
                (att_db - send_db).abs() <= 0.2,
                "lfe_send_db={send_db} expected delta, got {att_db}"
            );
        }

        // Strict mute at -60.0 dB.
        let r_mute = render_spatial_surround(
            &s60,
            SR,
            &SpatialPannerConfig {
                lfe_send_db: -60.0,
                ..cfg
            },
        )
        .unwrap();
        for frame in r_mute.samples.chunks_exact(ch_count) {
            assert_eq!(
                frame[lfe_idx].to_bits(),
                0,
                "LFE must be exact +0.0 at -60 dB"
            );
        }
        assert_eq!(r_mute.report.lfe_peak_linear.to_bits(), 0);
    }

    // Stereo 2.0 has no LFE channel.
    let st_res = render_spatial_surround(
        &s60,
        SR,
        &SpatialPannerConfig {
            layout: SpatialChannelLayout::Stereo2_0,
            lfe_send_db: 0.0,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(st_res.samples.len(), s60.len() * 2);
    assert_eq!(st_res.report.lfe_peak_linear.to_bits(), 0);
}

#[test]
fn s4_itu_bs775_folddown_channels_phase_and_boundaries() {
    let tone = sine_mono(440.0, 0.1, 0.5, SR);
    let frames = tone.len();

    let build = |layout: SpatialChannelLayout, active: &[(usize, f32)]| -> Vec<f32> {
        let chs = layout.channel_count();
        let mut buf = vec![0.0_f32; frames * chs];
        for (i, &s) in tone.iter().enumerate() {
            for &(ch, scale) in active {
                buf[i * chs + ch] = s * scale;
            }
        }
        buf
    };

    // In-phase L = R (Stereo 2.0).
    let in_phase = build(SpatialChannelLayout::Stereo2_0, &[(0, 1.0), (1, 1.0)]);
    let fd_in =
        folddown_to_stereo_and_mono(&in_phase, SpatialChannelLayout::Stereo2_0, SR).unwrap();
    assert!(fd_in.report.phase_correlation >= 0.9999);
    assert!(fd_in.report.stereo_folddown_delta_db.abs() <= 0.05);
    assert!(fd_in.report.mono_folddown_delta_db.abs() <= 0.05);

    // Center solo in 5.1 & 7.1.4.
    for &layout in &[
        SpatialChannelLayout::Surround5_1,
        SpatialChannelLayout::Atmos7_1_4,
    ] {
        let center_only = build(layout, &[(2, 1.0)]);
        let fd_c = folddown_to_stereo_and_mono(&center_only, layout, SR).unwrap();
        assert!(fd_c.report.phase_correlation >= 0.9999);
        assert!(fd_c.report.stereo_folddown_delta_db.abs() <= 0.05);
        assert!(fd_c.report.mono_folddown_delta_db.abs() <= 0.05);
    }

    // Antiphase L = +s, R = -s cancels mono completely.
    let anti = build(SpatialChannelLayout::Stereo2_0, &[(0, 1.0), (1, -1.0)]);
    let fd_anti = folddown_to_stereo_and_mono(&anti, SpatialChannelLayout::Stereo2_0, SR).unwrap();
    println!(
        "[S4] antiphase: r={:.6}, mono_delta={:.2}dB",
        fd_anti.report.phase_correlation, fd_anti.report.mono_folddown_delta_db
    );
    assert!(fd_anti.report.phase_correlation <= -0.9999);
    assert!(fd_anti.report.mono_folddown_delta_db <= -40.0);
    assert_eq!(fd_anti.report.mono_folddown_delta_db, -120.0);
    assert_no_neg_zero_f32(&fd_anti.stereo_samples, "S4/anti_stereo");
    assert_no_neg_zero_f32(&fd_anti.mono_samples, "S4/anti_mono");

    // Left-only L = s, R = 0 confirms non-swap and -3.01 dB mono folddown.
    let l_only = build(SpatialChannelLayout::Stereo2_0, &[(0, 1.0)]);
    let fd_l = folddown_to_stereo_and_mono(&l_only, SpatialChannelLayout::Stereo2_0, SR).unwrap();
    assert!(fd_l.report.stereo_folddown_delta_db.abs() <= 0.05);
    assert!((fd_l.report.mono_folddown_delta_db - (-3.0103)).abs() <= 0.05);
    assert_eq!(fd_l.report.phase_correlation.to_bits(), 0);
    assert!(channel_rms(&fd_l.stereo_samples, 2, 0, 0) > 0.1);
    assert_eq!(channel_rms(&fd_l.stereo_samples, 2, 1, 0), 0.0);

    // Every surround/side/height channel individually and in L/R pairs.
    let pairs: &[(SpatialChannelLayout, &[(usize, usize)])] = &[
        (SpatialChannelLayout::Surround5_1, &[(4, 5)]),
        (
            SpatialChannelLayout::Atmos7_1_4,
            &[(4, 5), (6, 7), (8, 9), (10, 11)],
        ),
    ];
    for &(layout, lr_pairs) in pairs {
        for &(l_ch, r_ch) in lr_pairs {
            // Left solo
            let fd_sl =
                folddown_to_stereo_and_mono(&build(layout, &[(l_ch, 1.0)]), layout, SR).unwrap();
            assert!((fd_sl.report.stereo_folddown_delta_db - (-3.0103)).abs() <= 0.05);
            assert!((fd_sl.report.mono_folddown_delta_db - (-6.0206)).abs() <= 0.05);
            assert!(channel_rms(&fd_sl.stereo_samples, 2, 0, 0) > 0.1);
            assert_eq!(channel_rms(&fd_sl.stereo_samples, 2, 1, 0), 0.0);

            // Right solo
            let fd_sr =
                folddown_to_stereo_and_mono(&build(layout, &[(r_ch, 1.0)]), layout, SR).unwrap();
            assert!((fd_sr.report.stereo_folddown_delta_db - (-3.0103)).abs() <= 0.05);
            assert!((fd_sr.report.mono_folddown_delta_db - (-6.0206)).abs() <= 0.05);
            assert_eq!(channel_rms(&fd_sr.stereo_samples, 2, 0, 0), 0.0);
            assert!(channel_rms(&fd_sr.stereo_samples, 2, 1, 0) > 0.1);

            // In-phase L/R pair
            let fd_pr = folddown_to_stereo_and_mono(
                &build(layout, &[(l_ch, 1.0), (r_ch, 1.0)]),
                layout,
                SR,
            )
            .unwrap();
            assert!((fd_pr.report.stereo_folddown_delta_db - (-3.0103)).abs() <= 0.05);
            assert!((fd_pr.report.mono_folddown_delta_db - (-3.0103)).abs() <= 0.05);
            assert!(fd_pr.report.phase_correlation >= 0.9999);
        }

        // LFE exclusion verification.
        let without_lfe = build(layout, &[(0, 0.8), (2, 0.6)]);
        let with_lfe = build(layout, &[(0, 0.8), (2, 0.6), (3, 1.0)]);
        let fd_no = folddown_to_stereo_and_mono(&without_lfe, layout, SR).unwrap();
        let fd_yes = folddown_to_stereo_and_mono(&with_lfe, layout, SR).unwrap();
        assert_eq!(fd_no.stereo_samples, fd_yes.stereo_samples);
        assert_eq!(fd_no.mono_samples, fd_yes.mono_samples);
        assert_eq!(fd_no.report, fd_yes.report);
    }

    // Silence and degenerate low-energy correlation boundaries.
    let silence = vec![-0.0_f32; frames * 6];
    let fd_sil =
        folddown_to_stereo_and_mono(&silence, SpatialChannelLayout::Surround5_1, SR).unwrap();
    assert_eq!(fd_sil.report.stereo_folddown_delta_db.to_bits(), 0);
    assert_eq!(fd_sil.report.mono_folddown_delta_db.to_bits(), 0);
    assert_eq!(fd_sil.report.phase_correlation.to_bits(), 0);
    assert_no_neg_zero_f32(&fd_sil.stereo_samples, "S4/silence_stereo");
    assert_no_neg_zero_f32(&fd_sil.mono_samples, "S4/silence_mono");

    let tiny = vec![1e-16_f32; 64 * 2];
    let fd_tiny = folddown_to_stereo_and_mono(&tiny, SpatialChannelLayout::Stereo2_0, SR).unwrap();
    assert_eq!(fd_tiny.report.phase_correlation.to_bits(), 0);
}

#[test]
fn s5_binaural_itd_ild_symmetry_validation_and_determinism() {
    // 1. Single-sample impulse ITD measurement (avoids LPF group-delay peak distortion).
    let mut impulse = vec![0.0_f32; 256];
    impulse[16] = 1.0;

    let right_cfg = SpatialPannerConfig {
        pan_x: 1.0,
        pan_y: 0.0,
        elevation_z: 0.0,
        spread: 0.0,
        ..Default::default()
    };
    let left_cfg = SpatialPannerConfig {
        pan_x: -1.0,
        ..right_cfg.clone()
    };
    let center_cfg = SpatialPannerConfig {
        pan_x: 0.0,
        ..right_cfg.clone()
    };

    let b_right = render_binaural_spatial(&impulse, SR, &right_cfg).unwrap();
    let b_left = render_binaural_spatial(&impulse, SR, &left_cfg).unwrap();
    let b_center = render_binaural_spatial(&impulse, SR, &center_cfg).unwrap();

    let peak_idx = |buf: &[f32], ch: usize| -> usize {
        buf.as_chunks::<2>()
            .0
            .iter()
            .enumerate()
            .max_by(|a, b| a.1[ch].abs().total_cmp(&b.1[ch].abs()))
            .unwrap()
            .0
    };
    let r_peak_r = peak_idx(&b_right.samples, 1);
    let r_peak_l = peak_idx(&b_right.samples, 0);
    let itd_samples = r_peak_l as f64 - r_peak_r as f64;
    let itd_ms = itd_samples * 1_000.0 / f64::from(SR);
    println!("[S5] right-pan impulse ITD: {itd_ms:.4} ms (R@{r_peak_r}, L@{r_peak_l})");
    assert!(r_peak_r < r_peak_l, "right ear must arrive before left ear");
    assert!(
        (itd_ms - 0.6558).abs() <= 0.10,
        "ITD expected ~0.656 ms +/- 0.10 ms, got {itd_ms:.4} ms"
    );

    // Exact left/right mirror symmetry.
    for (r_frame, l_frame) in b_right
        .samples
        .as_chunks::<2>()
        .0
        .iter()
        .zip(b_left.samples.as_chunks::<2>().0.iter())
    {
        assert!((r_frame[0] - l_frame[1]).abs() <= 1e-6);
        assert!((r_frame[1] - l_frame[0]).abs() <= 1e-6);
    }

    // Exact bit-for-bit center identity (diff == 0.0).
    for (i, frame) in b_center.samples.as_chunks::<2>().0.iter().enumerate() {
        assert_eq!(
            frame[0].to_bits(),
            frame[1].to_bits(),
            "center binaural mismatch at frame {i}"
        );
    }

    // 2. Frequency-dependent head-shadow ILD: 4 kHz >> 200 Hz.
    let skip = (0.10 * f64::from(SR)) as usize;
    let s200 = sine_mono(200.0, 0.3, 0.5, SR);
    let s4k = sine_mono(4_000.0, 0.3, 0.5, SR);
    let b200 = render_binaural_spatial(&s200, SR, &right_cfg).unwrap();
    let b4k = render_binaural_spatial(&s4k, SR, &right_cfg).unwrap();
    let ild_200 = db_diff(
        channel_rms(&b200.samples, 2, 1, skip),
        channel_rms(&b200.samples, 2, 0, skip),
    );
    let ild_4k = db_diff(
        channel_rms(&b4k.samples, 2, 1, skip),
        channel_rms(&b4k.samples, 2, 0, skip),
    );
    println!("[S5] binaural right-pan ILD: 200Hz={ild_200:.2}dB, 4kHz={ild_4k:.2}dB");
    assert!(
        ild_4k >= 15.0,
        "4 kHz ILD should be >= 15 dB, got {ild_4k:.2}"
    );
    assert!(
        ild_4k - ild_200 >= 3.0,
        "4 kHz ILD must exceed 200 Hz ILD by >= 3 dB (got {ild_4k:.2} vs {ild_200:.2})"
    );

    // 3. spread=1.0 collapses to center; elevation_z=1.0 reduces ITD vs z=0.0.
    let b_spread = render_binaural_spatial(
        &impulse,
        SR,
        &SpatialPannerConfig {
            spread: 1.0,
            ..right_cfg.clone()
        },
    )
    .unwrap();
    for frame in b_spread.samples.as_chunks::<2>().0.iter() {
        assert_eq!(frame[0].to_bits(), frame[1].to_bits());
    }
    let b_elev = render_binaural_spatial(
        &impulse,
        SR,
        &SpatialPannerConfig {
            elevation_z: 1.0,
            ..right_cfg.clone()
        },
    )
    .unwrap();
    assert!(
        b_elev.report.peak_itd_ms < b_right.report.peak_itd_ms,
        "elevation z=1 must shorten ITD ({} vs {})",
        b_elev.report.peak_itd_ms,
        b_right.report.peak_itd_ms
    );
    let elev_peak_l = peak_idx(&b_elev.samples, 0);
    assert!(
        elev_peak_l < r_peak_l,
        "elevation z=1 waveform left-ear delay must shorten ({elev_peak_l} vs {r_peak_l})"
    );

    // 3b. Continuous head-shadow alpha across theta = 0 at 192 kHz / 15 kHz (regression for B1).
    let s15k_192 = sine_mono(15_000.0, 0.01, 0.5, 192_000);
    let b_c192 = render_binaural_spatial(
        &s15k_192,
        192_000,
        &SpatialPannerConfig {
            pan_x: 0.0,
            pan_y: 0.0,
            ..Default::default()
        },
    )
    .unwrap();
    let b_tiny_192 = render_binaural_spatial(
        &s15k_192,
        192_000,
        &SpatialPannerConfig {
            pan_x: 1e-9,
            pan_y: 0.0,
            ..Default::default()
        },
    )
    .unwrap();
    let max_zero_cross_diff = b_c192
        .samples
        .iter()
        .zip(b_tiny_192.samples.iter())
        .map(|(&a, &b)| (f64::from(a) - f64::from(b)).abs())
        .fold(0.0_f64, f64::max);
    println!("[S5] 192kHz/15kHz pan_x=0 vs 1e-9 max_diff={max_zero_cross_diff:.3e}");
    assert!(
        max_zero_cross_diff <= 1e-5,
        "discontinuity crossing pan_x=0 at 192 kHz / 15 kHz: {max_zero_cross_diff}"
    );

    // 4. LrPendulum crossing pan_x=0 stays smooth without clicks.
    let freq = 440.0_f64;
    let amp = 0.5_f64;
    let s440 = sine_mono(freq, 0.25, amp, SR);
    let b_pend = render_binaural_spatial(
        &s440,
        SR,
        &SpatialPannerConfig {
            trajectory: SpatialTrajectory::LrPendulum,
            phase_start: 0.0,
            phase_end: 1.0,
            ..Default::default()
        },
    )
    .unwrap();
    assert_no_neg_zero_f32(&b_pend.samples, "S5/pendulum");
    // Input max slope is amp * 2 * PI * freq / SR; allow generous headroom for Doppler + gain ramp.
    let max_allowed_step = amp * (2.0 * PI * freq / f64::from(SR)) * 2.5 + 0.02;
    let mut max_step = 0.0_f64;
    for pair in b_pend.samples.as_chunks::<2>().0.windows(2) {
        let dl = (f64::from(pair[1][0]) - f64::from(pair[0][0])).abs();
        let dr = (f64::from(pair[1][1]) - f64::from(pair[0][1])).abs();
        max_step = max_step.max(dl).max(dr);
    }
    println!("[S5] LrPendulum max_step={max_step:.5} (limit={max_allowed_step:.5})");
    assert!(max_step <= max_allowed_step);

    // 5. Validation, OOM budget rejection, -0.0 cleanup, and bit determinism.
    assert!(render_spatial_surround(&[0.1], 7_999, &right_cfg).is_err());
    assert!(render_spatial_surround(&[0.1], 192_001, &right_cfg).is_err());
    assert!(render_spatial_surround(&[0.1], 8_000, &right_cfg).is_ok());
    assert!(render_spatial_surround(&[0.1], 192_000, &right_cfg).is_ok());
    assert!(render_spatial_surround(&[], SR, &right_cfg).is_err());
    assert!(render_spatial_surround(&[f32::NAN], SR, &right_cfg).is_err());
    assert!(render_spatial_surround(&[-f32::NAN], SR, &right_cfg).is_err());
    assert!(render_spatial_surround(&[f32::INFINITY], SR, &right_cfg).is_err());
    assert!(render_spatial_surround(
        &[0.1],
        SR,
        &SpatialPannerConfig {
            pan_x: 1.01,
            ..Default::default()
        }
    )
    .is_err());
    assert!(render_spatial_surround(
        &[0.1],
        SR,
        &SpatialPannerConfig {
            lfe_send_db: -60.1,
            ..Default::default()
        }
    )
    .is_err());
    assert!(render_spatial_surround(
        &[0.1],
        SR,
        &SpatialPannerConfig {
            lfe_crossover_hz: 39.9,
            ..Default::default()
        }
    )
    .is_err());
    assert!(folddown_to_stereo_and_mono(&[], SpatialChannelLayout::Stereo2_0, SR).is_err());
    assert!(folddown_to_stereo_and_mono(&[0.1; 5], SpatialChannelLayout::Surround5_1, SR).is_err());
    assert!(
        folddown_to_stereo_and_mono(&[f32::NAN; 2], SpatialChannelLayout::Stereo2_0, SR).is_err()
    );
    assert!(
        folddown_to_stereo_and_mono(&[-f32::NAN; 2], SpatialChannelLayout::Stereo2_0, SR).is_err()
    );
    assert!(validate_spatial_budget(usize::MAX, 12).is_err());
    assert!(validate_spatial_budget(MAX_SPATIAL_OUTPUT_SAMPLES / 12 + 1, 12).is_err());
    assert!(render_binaural_spatial(&[f32::NEG_INFINITY], SR, &right_cfg).is_err());
    assert!(render_binaural_spatial(&[-f32::NAN], SR, &right_cfg).is_err());

    // Silence with mixed +0.0 / -0.0 produces zero -0.0 bits in both samples and reports.
    let mixed_zero = vec![0.0_f32, -0.0_f32, 0.0_f32, -0.0_f32];
    let z_sp = render_spatial_surround(&mixed_zero, SR, &right_cfg).unwrap();
    let z_bi = render_binaural_spatial(&mixed_zero, SR, &right_cfg).unwrap();
    assert_no_neg_zero_f32(&z_sp.samples, "S5/zero_spatial");
    assert_no_neg_zero_f32(&z_bi.samples, "S5/zero_binaural");
    assert_no_neg_zero_f64(z_sp.report.lfe_crossover_hz, "S5/z_sp.lfe_crossover_hz");
    assert_no_neg_zero_f64(z_sp.report.lfe_send_db, "S5/z_sp.lfe_send_db");
    assert_no_neg_zero_f64(z_sp.report.lfe_peak_linear, "S5/z_sp.lfe_peak_linear");
    assert_no_neg_zero_f64(z_sp.report.peak_linear, "S5/z_sp.peak_linear");
    assert_no_neg_zero_f64(z_bi.report.left_rms, "S5/z_bi.left_rms");
    assert_no_neg_zero_f64(z_bi.report.right_rms, "S5/z_bi.right_rms");
    assert_no_neg_zero_f64(z_bi.report.left_peak_linear, "S5/z_bi.left_peak_linear");
    assert_no_neg_zero_f64(z_bi.report.right_peak_linear, "S5/z_bi.right_peak_linear");
    assert_no_neg_zero_f64(z_bi.report.peak_itd_ms, "S5/z_bi.peak_itd_ms");

    // Bit-for-bit determinism across repeated executions.
    let det_sp_1 = render_spatial_surround(
        &s200,
        SR,
        &SpatialPannerConfig {
            layout: SpatialChannelLayout::Atmos7_1_4,
            lfe_send_db: -3.0,
            trajectory: SpatialTrajectory::Orbit360,
            ..Default::default()
        },
    )
    .unwrap();
    let det_sp_2 = render_spatial_surround(
        &s200,
        SR,
        &SpatialPannerConfig {
            layout: SpatialChannelLayout::Atmos7_1_4,
            lfe_send_db: -3.0,
            trajectory: SpatialTrajectory::Orbit360,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(det_sp_1.samples.len(), det_sp_2.samples.len());
    for (a, b) in det_sp_1.samples.iter().zip(det_sp_2.samples.iter()) {
        assert_eq!(a.to_bits(), b.to_bits());
    }
    assert_eq!(det_sp_1.report, det_sp_2.report);

    let det_fd_1 =
        folddown_to_stereo_and_mono(&det_sp_1.samples, SpatialChannelLayout::Atmos7_1_4, SR)
            .unwrap();
    let det_fd_2 =
        folddown_to_stereo_and_mono(&det_sp_2.samples, SpatialChannelLayout::Atmos7_1_4, SR)
            .unwrap();
    for (a, b) in det_fd_1
        .stereo_samples
        .iter()
        .zip(det_fd_2.stereo_samples.iter())
    {
        assert_eq!(a.to_bits(), b.to_bits());
    }
    for (a, b) in det_fd_1
        .mono_samples
        .iter()
        .zip(det_fd_2.mono_samples.iter())
    {
        assert_eq!(a.to_bits(), b.to_bits());
    }
    assert_eq!(det_fd_1.report, det_fd_2.report);

    let det_bi_1 = render_binaural_spatial(&s4k, SR, &right_cfg).unwrap();
    let det_bi_2 = render_binaural_spatial(&s4k, SR, &right_cfg).unwrap();
    for (a, b) in det_bi_1.samples.iter().zip(det_bi_2.samples.iter()) {
        assert_eq!(a.to_bits(), b.to_bits());
    }
    assert_eq!(det_bi_1.report, det_bi_2.report);
}
