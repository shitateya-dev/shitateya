use std::f64::consts::PI;

use shitateya_core::features::audio_dsp::domain::{
    estimate_noise_profile, restore_voice_pcm, AudioDspError, DeEsserConfig, DePlosiveConfig,
    HumRemovalConfig, NoiseProfile, PowerLineFrequency, SpectralDenoiseConfig,
    VoiceRestorationConfig, DEFAULT_RESTORE_FFT_SIZE, MAX_RESTORE_SAMPLES,
};

const SR_48K: u32 = 48_000;

/// Deterministic Box-Muller Gaussian pseudo-random generator (zero external deps).
struct GaussianRng {
    state: u64,
    spare: Option<f64>,
}

impl GaussianRng {
    fn new(seed: u64) -> Self {
        Self {
            state: seed ^ 0x9E37_79B9_7F4A_7C15,
            spare: None,
        }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    fn next_uniform(&mut self) -> f64 {
        // Strictly in (0, 1) to keep ln() finite
        ((self.next_u64() >> 11) as f64 + 0.5) / ((1u64 << 53) as f64)
    }

    fn next_normal(&mut self) -> f64 {
        if let Some(s) = self.spare.take() {
            return s;
        }
        let u1 = self.next_uniform();
        let u2 = self.next_uniform();
        let r = (-2.0 * u1.ln()).sqrt();
        let theta = 2.0 * PI * u2;
        self.spare = Some(r * theta.sin());
        r * theta.cos()
    }
}

fn tone_sample(freq_hz: f64, sr: u32, idx: usize) -> f64 {
    (2.0 * PI * freq_hz * idx as f64 / f64::from(sr)).sin()
}

fn rms_f64(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    (sum_sq / samples.len() as f64).sqrt()
}

fn snr_db(reference: &[f32], observed: &[f32]) -> f64 {
    assert_eq!(reference.len(), observed.len());
    let mut sig_sq = 0.0_f64;
    let mut err_sq = 0.0_f64;
    for (&r, &o) in reference.iter().zip(observed.iter()) {
        let rf = f64::from(r);
        let diff = f64::from(o) - rf;
        sig_sq += rf * rf;
        err_sq += diff * diff;
    }
    if err_sq <= 1e-24 {
        return 160.0;
    }
    10.0 * (sig_sq / err_sq).log10()
}

fn max_abs_diff(a: &[f32], b: &[f32]) -> f64 {
    assert_eq!(a.len(), b.len());
    a.iter()
        .zip(b.iter())
        .map(|(&x, &y)| (f64::from(x) - f64::from(y)).abs())
        .fold(0.0_f64, f64::max)
}

/// Goertzel single-frequency DFT magnitude on mono slice (Hann-windowed for low leakage).
fn goertzel_mag(samples: &[f32], sr: u32, target_hz: f64) -> f64 {
    let n = samples.len();
    assert!(n > 0);
    let w = 2.0 * PI * target_hz / f64::from(sr);
    let coeff = 2.0 * w.cos();
    let mut s1 = 0.0_f64;
    let mut s2 = 0.0_f64;
    let mut win_sum = 0.0_f64;
    for (i, &x) in samples.iter().enumerate() {
        let win = 0.5 * (1.0 - (2.0 * PI * i as f64 / n as f64).cos());
        win_sum += win;
        let s0 = f64::from(x) * win + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    let power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    (power.max(0.0)).sqrt() * 2.0 / win_sum.max(1e-12)
}

fn mag_diff_db(before: f64, after: f64) -> f64 {
    let b = before.max(1e-12);
    let a = after.max(1e-12);
    20.0 * (a / b).log10()
}

fn zero_reduction_config() -> VoiceRestorationConfig {
    VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: true,
            fft_size: DEFAULT_RESTORE_FFT_SIZE,
            reduction_db: 0.0,
            auto_noise_floor: false,
            ..SpectralDenoiseConfig::default()
        },
        hum_removal: HumRemovalConfig::default(),
        de_plosive: DePlosiveConfig::default(),
        de_esser: DeEsserConfig::default(),
    }
}

fn generate_voice_with_pauses(sr: u32, total_frames: usize) -> (Vec<f32>, Vec<bool>) {
    let mut clean = vec![0.0_f32; total_frames];
    let mut active = vec![false; total_frames];
    // ~30% silence pauses: first 15%, middle 15%
    let p1_end = (total_frames as f64 * 0.15) as usize;
    let p2_start = (total_frames as f64 * 0.55) as usize;
    let p2_end = (total_frames as f64 * 0.70) as usize;

    for i in 0..total_frames {
        let is_pause = i < p1_end || (i >= p2_start && i < p2_end);
        if !is_pause {
            active[i] = true;
            let s = 0.22 * tone_sample(440.0, sr, i)
                + 0.18 * tone_sample(1_000.0, sr, i)
                + 0.12 * tone_sample(2_000.0, sr, i)
                + 0.08 * tone_sample(3_500.0, sr, i);
            clean[i] = s as f32;
        }
    }
    (clean, active)
}

#[test]
fn scenario_1_stft_cola_perfect_reconstruction_and_boundary_lengths() {
    let cfg = zero_reduction_config();

    // Mono + stereo multi-tone round-trip (peak ~0.5)
    let frames = 48_000;
    let mono: Vec<f32> = (0..frames)
        .map(|i| {
            let mut s = 0.25 * tone_sample(440.0, SR_48K, i)
                + 0.15 * tone_sample(1_000.0, SR_48K, i)
                + 0.10 * tone_sample(3_500.0, SR_48K, i);
            if i == 0 {
                s = -0.0;
            }
            s as f32
        })
        .collect();
    let res = restore_voice_pcm(&mono, SR_48K, 1, &cfg, None).expect("mono round-trip");
    let mono_snr = snr_db(&mono, &res.samples);
    let mono_err = max_abs_diff(&mono, &res.samples);
    assert!(res.report.processed_stft_frames > 0, "must execute STFT");
    assert_eq!(res.samples.len(), mono.len());
    assert!(res
        .samples
        .iter()
        .all(|s| s.is_finite() && !(*s == 0.0 && s.is_sign_negative())));
    assert!(
        mono_snr >= 100.0,
        "expected SNR >= 100 dB, got {mono_snr:.2}"
    );
    assert!(
        mono_err < 1e-5,
        "expected max_err < 1e-5, got {mono_err:.3e}"
    );

    // Stereo round-trip
    let mut stereo = Vec::with_capacity(frames * 2);
    for (i, &m) in mono.iter().enumerate() {
        stereo.push(m);
        stereo.push((0.4 * tone_sample(660.0, SR_48K, i)) as f32);
    }
    let st_res = restore_voice_pcm(&stereo, SR_48K, 2, &cfg, None).expect("stereo round-trip");
    let st_snr = snr_db(&stereo, &st_res.samples);
    let st_err = max_abs_diff(&stereo, &st_res.samples);
    assert!(st_res.report.processed_stft_frames > 0);
    assert_eq!(st_res.samples.len(), stereo.len());
    assert!(st_snr >= 100.0, "stereo SNR={st_snr:.2}");
    assert!(st_err < 1e-5, "stereo max_err={st_err:.3e}");

    // Short & FFT boundary lengths including -0.0 normalization
    for &len in &[1usize, 17, 256, 500, 1023, 1024, 1025] {
        let mut buf: Vec<f32> = (0..len)
            .map(|i| (0.4 * tone_sample(880.0, SR_48K, i)) as f32)
            .collect();
        buf[0] = -0.0;
        let out = restore_voice_pcm(&buf, SR_48K, 1, &cfg, None).expect("boundary len");
        assert!(out.report.processed_stft_frames > 0);
        assert_eq!(out.samples.len(), len);
        assert!(!(out.samples[0] == 0.0 && out.samples[0].is_sign_negative()));
        let err = max_abs_diff(&buf, &out.samples);
        assert!(err < 1e-5, "len={len} err={err:.3e}");
    }

    println!(
        "[S1 STFT COLA] mono SNR={mono_snr:.2} dB max_err={mono_err:.2e} frames={} | stereo SNR={st_snr:.2} dB max_err={st_err:.2e}",
        res.report.processed_stft_frames
    );
}

#[test]
fn scenario_2_spectral_denoise_explicit_auto_floor_and_active_segment() {
    let total_frames = SR_48K as usize * 2; // 2.0 sec
    let noise_std = 0.06_f64;
    let mut rng = GaussianRng::new(0x1272_CAFE);

    // Room-tone noise-only clip for explicit profile learning
    let room_tone: Vec<f32> = (0..SR_48K as usize)
        .map(|_| (noise_std * rng.next_normal()) as f32)
        .collect();
    let profile = estimate_noise_profile(&room_tone, SR_48K, 1, DEFAULT_RESTORE_FFT_SIZE)
        .expect("estimate noise profile");
    assert!(profile.frame_count >= 100);

    let (clean, active) = generate_voice_with_pauses(SR_48K, total_frames);
    let noisy: Vec<f32> = clean
        .iter()
        .map(|&c| (f64::from(c) + noise_std * rng.next_normal()) as f32)
        .collect();
    let input_snr = snr_db(&clean, &noisy);

    let cfg_explicit = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: true,
            fft_size: DEFAULT_RESTORE_FFT_SIZE,
            reduction_db: 22.0,
            sensitivity: 1.5,
            smoothing: 0.80,
            spectral_floor_db: -24.0,
            auto_noise_floor: false,
            ..SpectralDenoiseConfig::default()
        },
        ..VoiceRestorationConfig::default()
    };
    let out_exp = restore_voice_pcm(&noisy, SR_48K, 1, &cfg_explicit, Some(&profile))
        .expect("explicit profile denoise");
    assert!(!out_exp.report.used_auto_noise_profile);
    let exp_snr = snr_db(&clean, &out_exp.samples);
    let exp_gain = exp_snr - input_snr;

    // Silence segment RMS attenuation
    let pause_in: Vec<f32> = noisy
        .iter()
        .zip(&active)
        .filter(|(_, &a)| !a)
        .map(|(&x, _)| x)
        .collect();
    let pause_out: Vec<f32> = out_exp
        .samples
        .iter()
        .zip(&active)
        .filter(|(_, &a)| !a)
        .map(|(&x, _)| x)
        .collect();
    let pause_att_db = -mag_diff_db(rms_f64(&pause_in), rms_f64(&pause_out));

    // Active speech segment residual noise reduction (anti-gate check!)
    let act_clean: Vec<f32> = clean
        .iter()
        .zip(&active)
        .filter(|(_, &a)| a)
        .map(|(&x, _)| x)
        .collect();
    let act_in: Vec<f32> = noisy
        .iter()
        .zip(&active)
        .filter(|(_, &a)| a)
        .map(|(&x, _)| x)
        .collect();
    let act_out: Vec<f32> = out_exp
        .samples
        .iter()
        .zip(&active)
        .filter(|(_, &a)| a)
        .map(|(&x, _)| x)
        .collect();
    let act_snr_gain = snr_db(&act_clean, &act_out) - snr_db(&act_clean, &act_in);

    // Target tone preservation including 3.5 kHz high band (anti-LPF check!)
    let seg_start = (SR_48K as f64 * 0.25) as usize;
    let seg_end = (SR_48K as f64 * 0.50) as usize;
    for &freq in &[440.0, 1_000.0, 2_000.0, 3_500.0] {
        let m_in = goertzel_mag(&clean[seg_start..seg_end], SR_48K, freq);
        let m_out = goertzel_mag(&out_exp.samples[seg_start..seg_end], SR_48K, freq);
        let loss_db = -mag_diff_db(m_in, m_out);
        assert!(
            loss_db < 3.0,
            "target {freq} Hz loss={loss_db:.2} dB >= 3.0"
        );
    }

    assert!(
        exp_gain >= 10.0,
        "expected SNR gain >= 10 dB, got {exp_gain:.2}"
    );
    assert!(
        pause_att_db >= 10.0,
        "expected pause attenuation >= 10 dB, got {pause_att_db:.2}"
    );
    assert!(
        act_snr_gain >= 3.0,
        "expected active-speech SNR gain >= 3 dB, got {act_snr_gain:.2}"
    );

    // reduction_db monotonicity (6 dB vs 24 dB on pure noise)
    let mut cfg_6 = cfg_explicit.clone();
    cfg_6.spectral_denoise.reduction_db = 6.0;
    let mut cfg_24 = cfg_explicit.clone();
    cfg_24.spectral_denoise.reduction_db = 24.0;
    let out_6 = restore_voice_pcm(&room_tone, SR_48K, 1, &cfg_6, Some(&profile)).unwrap();
    let out_24 = restore_voice_pcm(&room_tone, SR_48K, 1, &cfg_24, Some(&profile)).unwrap();
    assert!(
        rms_f64(&out_24.samples) < rms_f64(&out_6.samples),
        "24 dB reduction must yield lower residual than 6 dB"
    );

    // spectral_floor_db clamps attenuation near -18 dB when reduction_db = 36 dB
    let cfg_floor = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: true,
            fft_size: DEFAULT_RESTORE_FFT_SIZE,
            reduction_db: 36.0,
            sensitivity: 2.0,
            smoothing: 0.85,
            spectral_floor_db: -18.0,
            auto_noise_floor: false,
            ..SpectralDenoiseConfig::default()
        },
        ..VoiceRestorationConfig::default()
    };
    let out_floor = restore_voice_pcm(&room_tone, SR_48K, 1, &cfg_floor, Some(&profile)).unwrap();
    let floor_att_db = -mag_diff_db(rms_f64(&room_tone), rms_f64(&out_floor.samples));
    assert!(
        (12.0..=22.0).contains(&floor_att_db),
        "expected floor-clamped attenuation in 12..=22 dB, got {floor_att_db:.2} dB"
    );

    // Auto noise floor estimation mode
    let cfg_auto = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: true,
            fft_size: DEFAULT_RESTORE_FFT_SIZE,
            reduction_db: 22.0,
            sensitivity: 1.5,
            smoothing: 0.80,
            spectral_floor_db: -24.0,
            auto_noise_floor: true,
            auto_noise_percentile: 0.15,
            link_stereo_gain: true,
        },
        ..VoiceRestorationConfig::default()
    };
    let out_auto = restore_voice_pcm(&noisy, SR_48K, 1, &cfg_auto, None).expect("auto denoise");
    assert!(out_auto.report.used_auto_noise_profile);
    assert!(out_auto.report.noise_profile_frames >= 1);
    let auto_gain = snr_db(&clean, &out_auto.samples) - input_snr;
    assert!(
        auto_gain >= 10.0,
        "expected auto SNR gain >= 10 dB, got {auto_gain:.2}"
    );
    for &freq in &[440.0, 1_000.0, 3_500.0] {
        let m_in = goertzel_mag(&clean[seg_start..seg_end], SR_48K, freq);
        let m_out = goertzel_mag(&out_auto.samples[seg_start..seg_end], SR_48K, freq);
        let loss_db = -mag_diff_db(m_in, m_out);
        assert!(
            loss_db < 3.0,
            "auto target {freq} Hz loss={loss_db:.2} dB >= 3.0"
        );
    }

    // Continuous voice without silence frames must not panic/NaN/collapse to zero
    let continuous: Vec<f32> = (0..SR_48K as usize)
        .map(|i| (0.3 * tone_sample(440.0, SR_48K, i) + 0.02 * rng.next_normal()) as f32)
        .collect();
    let out_cont = restore_voice_pcm(&continuous, SR_48K, 1, &cfg_auto, None).expect("continuous");
    assert!(out_cont.samples.iter().all(|s| s.is_finite()));
    let cont_rms = rms_f64(&out_cont.samples);
    assert!(cont_rms > 0.01, "continuous voice collapsed to {cont_rms}");

    // Mono-learned NoiseProfile applied to stereo voice must work cleanly and improve SNR
    let mut stereo_noisy = Vec::with_capacity(total_frames * 2);
    let mut stereo_clean = Vec::with_capacity(total_frames * 2);
    for &c in &clean {
        stereo_clean.push(c);
        stereo_clean.push(c * 0.6);
        stereo_noisy.push((f64::from(c) + noise_std * rng.next_normal()) as f32);
        stereo_noisy.push((f64::from(c) * 0.6 + noise_std * rng.next_normal()) as f32);
    }
    let out_m2s = restore_voice_pcm(&stereo_noisy, SR_48K, 2, &cfg_explicit, Some(&profile))
        .expect("mono profile on stereo");
    let m2s_gain = snr_db(&stereo_clean, &out_m2s.samples) - snr_db(&stereo_clean, &stereo_noisy);
    assert!(
        m2s_gain >= 10.0,
        "mono->stereo profile gain={m2s_gain:.2} dB"
    );

    println!(
        "[S2 DENOISE] in_SNR={input_snr:.2} dB -> explicit_SNR={exp_snr:.2} dB (+{exp_gain:.2} dB) | auto=+{auto_gain:.2} dB | pause_att={pause_att_db:.2} dB | active_gain=+{act_snr_gain:.2} dB | floor_clamp={floor_att_db:.2} dB"
    );
}

#[test]
fn scenario_3_power_line_hum_notch_50hz_and_60hz_selectivity() {
    let frames = SR_48K as usize * 2; // 2.0 s
    let settle_skip = (SR_48K as f64 * 0.20) as usize; // <= 200 ms cap

    for (freq_enum, base_hz, inter_hzs) in [
        (
            PowerLineFrequency::Hz50,
            50.0,
            vec![75.0, 125.0, 175.0, 225.0, 320.0],
        ),
        (
            PowerLineFrequency::Hz60,
            60.0,
            vec![90.0, 150.0, 210.0, 270.0, 320.0],
        ),
    ] {
        // Pure hum (harmonics 1..=5)
        let hum_only: Vec<f32> = (0..frames)
            .map(|i| {
                let mut h = 0.0;
                for k in 1..=5 {
                    h += (0.20 / k as f64) * tone_sample(base_hz * k as f64, SR_48K, i);
                }
                h as f32
            })
            .collect();
        // Voice + hum combined
        let voice_plus_hum: Vec<f32> = (0..frames)
            .map(|i| {
                let v =
                    0.25 * tone_sample(440.0, SR_48K, i) + 0.20 * tone_sample(1_000.0, SR_48K, i);
                (v + f64::from(hum_only[i])) as f32
            })
            .collect();

        let cfg = VoiceRestorationConfig {
            spectral_denoise: SpectralDenoiseConfig {
                enabled: false,
                ..SpectralDenoiseConfig::default()
            },
            hum_removal: HumRemovalConfig {
                enabled: true,
                fundamental: freq_enum,
                harmonics: 5,
                q: 20.0,
                stages: 2,
            },
            ..VoiceRestorationConfig::default()
        };

        let out_hum = restore_voice_pcm(&hum_only, SR_48K, 1, &cfg, None).unwrap();
        assert_eq!(out_hum.report.applied_hum_harmonics_hz.len(), 5);
        let hum_att_db = -mag_diff_db(
            rms_f64(&hum_only[settle_skip..]),
            rms_f64(&out_hum.samples[settle_skip..]),
        );
        assert!(
            hum_att_db >= 25.0,
            "{base_hz}Hz hum attenuation={hum_att_db:.2} dB < 25"
        );

        let out_mix = restore_voice_pcm(&voice_plus_hum, SR_48K, 1, &cfg, None).unwrap();
        for &vf in &[440.0, 1_000.0] {
            let m_in = goertzel_mag(&voice_plus_hum[settle_skip..], SR_48K, vf);
            let m_out = goertzel_mag(&out_mix.samples[settle_skip..], SR_48K, vf);
            let loss = -mag_diff_db(m_in, m_out);
            assert!(
                loss < 1.0,
                "{base_hz}Hz hum notch hurt {vf}Hz by {loss:.3} dB"
            );
        }

        // High-Q narrowband selectivity: inter-notch freqs stay < 2.0 dB loss
        for &infreq in &inter_hzs {
            let probe: Vec<f32> = (0..frames)
                .map(|i| (0.3 * tone_sample(infreq, SR_48K, i)) as f32)
                .collect();
            let pout = restore_voice_pcm(&probe, SR_48K, 1, &cfg, None).unwrap();
            let loss = -mag_diff_db(
                rms_f64(&probe[settle_skip..]),
                rms_f64(&pout.samples[settle_skip..]),
            );
            assert!(
                loss < 2.0,
                "{base_hz}Hz notch inter-band {infreq}Hz loss={loss:.2} dB >= 2.0"
            );
        }

        // harmonics = 1 must attenuate fundamental while leaving 2nd & 3rd harmonics untouched
        let mut cfg_h1 = cfg.clone();
        cfg_h1.hum_removal.harmonics = 1;
        let out_h1 = restore_voice_pcm(&hum_only, SR_48K, 1, &cfg_h1, None).unwrap();
        assert_eq!(out_h1.report.applied_hum_harmonics_hz.len(), 1);
        let h1_loss = -mag_diff_db(
            goertzel_mag(&hum_only[settle_skip..], SR_48K, base_hz),
            goertzel_mag(&out_h1.samples[settle_skip..], SR_48K, base_hz),
        );
        let h2_loss = -mag_diff_db(
            goertzel_mag(&hum_only[settle_skip..], SR_48K, base_hz * 2.0),
            goertzel_mag(&out_h1.samples[settle_skip..], SR_48K, base_hz * 2.0),
        );
        let h3_loss = -mag_diff_db(
            goertzel_mag(&hum_only[settle_skip..], SR_48K, base_hz * 3.0),
            goertzel_mag(&out_h1.samples[settle_skip..], SR_48K, base_hz * 3.0),
        );
        assert!(h1_loss >= 25.0, "h1_loss={h1_loss:.2}");
        assert!(
            h2_loss < 2.0 && h3_loss < 2.0,
            "h2={h2_loss:.2} h3={h3_loss:.2}"
        );

        // 8 kHz & 44.1 kHz safety check
        for &sr in &[8_000u32, 44_100u32] {
            let short: Vec<f32> = (0..sr as usize)
                .map(|i| (0.2 * tone_sample(base_hz, sr, i)) as f32)
                .collect();
            let o = restore_voice_pcm(&short, sr, 1, &cfg, None).unwrap();
            assert_eq!(o.report.applied_hum_harmonics_hz.len(), 5);
        }

        println!(
            "[S3 HUM {base_hz:.0}Hz] att={hum_att_db:.2} dB (h1={h1_loss:.2} dB, h2={h2_loss:.2} dB, h3={h3_loss:.2} dB)"
        );
    }
}

#[test]
fn scenario_4_de_plosive_and_de_esser_dynamic_control() {
    let frames = SR_48K as usize * 2; // 2.0 s
    let burst_start = (SR_48K as f64 * 0.40) as usize;
    let burst_end = (SR_48K as f64 * 0.70) as usize;
    let post_start = (SR_48K as f64 * 1.30) as usize;
    let post_end = (SR_48K as f64 * 1.60) as usize;

    // --- De-Plosive ---
    let plosive_cfg = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: false,
            ..SpectralDenoiseConfig::default()
        },
        de_plosive: DePlosiveConfig {
            enabled: true,
            cutoff_hz: 110.0,
            threshold_db: -24.0,
            max_reduction_db: 18.0,
            attack_ms: 2.0,
            release_ms: 60.0,
        },
        ..VoiceRestorationConfig::default()
    };

    let pop_sig: Vec<f32> = (0..frames)
        .map(|i| {
            let voice =
                0.18 * tone_sample(440.0, SR_48K, i) + 0.15 * tone_sample(1_000.0, SR_48K, i);
            let pop = if i >= burst_start && i < burst_end {
                0.70 * tone_sample(60.0, SR_48K, i)
            } else {
                // Below-threshold 60 Hz tone detects stuck release after burst ends
                0.02 * tone_sample(60.0, SR_48K, i)
            };
            (voice + pop) as f32
        })
        .collect();
    let pop_out = restore_voice_pcm(&pop_sig, SR_48K, 1, &plosive_cfg, None).unwrap();
    let meas_start = burst_start + 4_800; // after attack settling
    let pop_att_db = -mag_diff_db(
        goertzel_mag(&pop_sig[meas_start..burst_end], SR_48K, 60.0),
        goertzel_mag(&pop_out.samples[meas_start..burst_end], SR_48K, 60.0),
    );
    assert!(pop_att_db >= 8.0, "60Hz pop att={pop_att_db:.2} dB < 8.0");
    assert!(
        pop_out.report.max_de_plosive_reduction_db >= 8.0
            && pop_out.report.max_de_plosive_reduction_db
                <= plosive_cfg.de_plosive.max_reduction_db + 1e-6
    );
    for &vf in &[440.0, 1_000.0] {
        let loss = -mag_diff_db(
            goertzel_mag(&pop_sig[meas_start..burst_end], SR_48K, vf),
            goertzel_mag(&pop_out.samples[meas_start..burst_end], SR_48K, vf),
        );
        assert!(loss < 1.0, "de-plosive hurt {vf}Hz by {loss:.2} dB");
    }
    // Recovery after burst ends (both overall and specifically the 60 Hz band!)
    let post_loss = -mag_diff_db(
        rms_f64(&pop_sig[post_start..post_end]),
        rms_f64(&pop_out.samples[post_start..post_end]),
    );
    assert!(
        post_loss < 1.0,
        "de-plosive post-burst loss={post_loss:.2} dB"
    );
    let pop_post_60_loss = -mag_diff_db(
        goertzel_mag(&pop_sig[post_start..post_end], SR_48K, 60.0),
        goertzel_mag(&pop_out.samples[post_start..post_end], SR_48K, 60.0),
    );
    assert!(
        pop_post_60_loss < 1.0,
        "de-plosive post-burst 60Hz did not recover: loss={pop_post_60_loss:.2} dB"
    );

    // Below-threshold 60 Hz must NOT trigger
    let quiet_60: Vec<f32> = (0..SR_48K as usize)
        .map(|i| (0.02 * tone_sample(60.0, SR_48K, i)) as f32) // ~ -34 dB
        .collect();
    let q60_out = restore_voice_pcm(&quiet_60, SR_48K, 1, &plosive_cfg, None).unwrap();
    let q60_loss = -mag_diff_db(rms_f64(&quiet_60), rms_f64(&q60_out.samples));
    assert!(q60_loss < 1.0, "below-threshold 60Hz loss={q60_loss:.2}");
    assert_eq!(q60_out.report.max_de_plosive_reduction_db, 0.0);

    // --- De-Esser ---
    let deesser_cfg = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: false,
            ..SpectralDenoiseConfig::default()
        },
        de_esser: DeEsserConfig {
            enabled: true,
            low_hz: 4_000.0,
            high_hz: 10_000.0,
            threshold_db: -24.0,
            ratio: 6.0,
            max_reduction_db: 12.0,
            attack_ms: 1.0,
            release_ms: 35.0,
        },
        ..VoiceRestorationConfig::default()
    };

    let sib_sig: Vec<f32> = (0..frames)
        .map(|i| {
            let vowel =
                0.20 * tone_sample(500.0, SR_48K, i) + 0.20 * tone_sample(1_000.0, SR_48K, i);
            let sib = if i >= burst_start && i < burst_end {
                0.50 * tone_sample(7_000.0, SR_48K, i)
            } else {
                // Below-threshold 7 kHz tone detects stuck release after burst ends
                0.02 * tone_sample(7_000.0, SR_48K, i)
            };
            (vowel + sib) as f32
        })
        .collect();
    let sib_out = restore_voice_pcm(&sib_sig, SR_48K, 1, &deesser_cfg, None).unwrap();
    let sib_att_db = -mag_diff_db(
        goertzel_mag(&sib_sig[meas_start..burst_end], SR_48K, 7_000.0),
        goertzel_mag(&sib_out.samples[meas_start..burst_end], SR_48K, 7_000.0),
    );
    assert!(
        sib_att_db >= 6.0,
        "7kHz sibilance att={sib_att_db:.2} dB < 6.0"
    );
    assert!(
        sib_out.report.max_de_esser_reduction_db >= 6.0
            && sib_out.report.max_de_esser_reduction_db
                <= deesser_cfg.de_esser.max_reduction_db + 1e-6
    );
    for &vf in &[500.0, 1_000.0] {
        let loss = -mag_diff_db(
            goertzel_mag(&sib_sig[meas_start..burst_end], SR_48K, vf),
            goertzel_mag(&sib_out.samples[meas_start..burst_end], SR_48K, vf),
        );
        assert!(loss < 1.0, "de-esser hurt vowel {vf}Hz by {loss:.2} dB");
    }
    let sib_post_loss = -mag_diff_db(
        rms_f64(&sib_sig[post_start..post_end]),
        rms_f64(&sib_out.samples[post_start..post_end]),
    );
    assert!(
        sib_post_loss < 1.0,
        "de-esser post-burst loss={sib_post_loss:.2} dB"
    );
    let sib_post_7k_loss = -mag_diff_db(
        goertzel_mag(&sib_sig[post_start..post_end], SR_48K, 7_000.0),
        goertzel_mag(&sib_out.samples[post_start..post_end], SR_48K, 7_000.0),
    );
    assert!(
        sib_post_7k_loss < 1.0,
        "de-esser post-burst 7kHz did not recover: loss={sib_post_7k_loss:.2} dB"
    );

    // Below-threshold 7 kHz must NOT trigger + crossover flatness check at 2.5 kHz & 12 kHz
    for &probe_hz in &[2_500.0, 7_000.0, 12_000.0] {
        let quiet: Vec<f32> = (0..SR_48K as usize)
            .map(|i| (0.02 * tone_sample(probe_hz, SR_48K, i)) as f32)
            .collect();
        let qout = restore_voice_pcm(&quiet, SR_48K, 1, &deesser_cfg, None).unwrap();
        let diff = mag_diff_db(rms_f64(&quiet), rms_f64(&qout.samples)).abs();
        assert!(
            diff < 1.0,
            "de-esser flatness at {probe_hz}Hz diff={diff:.3} dB"
        );
        assert_eq!(qout.report.max_de_esser_reduction_db, 0.0);
    }

    println!(
        "[S4 DYNAMICS] de_plosive 60Hz={pop_att_db:.2} dB (rep={:.2}) | de_esser 7kHz={sib_att_db:.2} dB (rep={:.2})",
        pop_out.report.max_de_plosive_reduction_db,
        sib_out.report.max_de_esser_reduction_db
    );
}

#[test]
fn scenario_5_stereo_image_antiphase_determinism_silence_and_short() {
    let frames = SR_48K as usize;
    let mut rng = GaussianRng::new(0x55AA_1272);
    let mut stereo_in = Vec::with_capacity(frames * 2);
    let mut stereo_clean = Vec::with_capacity(frames * 2);

    // L is +6 dB louder than R (ratio = 2.0), plus uncorrelated noise
    for i in 0..frames {
        let is_pause = i < frames / 4;
        let voice_r = if is_pause {
            0.0
        } else {
            0.20 * tone_sample(880.0, SR_48K, i)
        };
        let voice_l = voice_r * 2.0;
        stereo_clean.push(voice_l as f32);
        stereo_clean.push(voice_r as f32);
        stereo_in.push((voice_l + 0.04 * rng.next_normal()) as f32);
        stereo_in.push((voice_r + 0.04 * rng.next_normal()) as f32);
    }

    let cfg = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: true,
            reduction_db: 20.0,
            link_stereo_gain: true,
            auto_noise_floor: true,
            ..SpectralDenoiseConfig::default()
        },
        ..VoiceRestorationConfig::default()
    };

    let out1 = restore_voice_pcm(&stereo_in, SR_48K, 2, &cfg, None).unwrap();
    let out2 = restore_voice_pcm(&stereo_in, SR_48K, 2, &cfg, None).unwrap();

    // Bit-exact determinism
    assert_eq!(out1.samples.len(), out2.samples.len());
    for (i, (&a, &b)) in out1.samples.iter().zip(out2.samples.iter()).enumerate() {
        assert_eq!(a.to_bits(), b.to_bits(), "non-deterministic sample at {i}");
    }
    assert_eq!(out1.report, out2.report);

    // Noise suppression actually occurred while preserving L/R image ratio < 0.5 dB
    let snr_gain = snr_db(&stereo_clean, &out1.samples) - snr_db(&stereo_clean, &stereo_in);
    assert!(snr_gain >= 8.0, "stereo denoise snr_gain={snr_gain:.2}");

    let l_out: Vec<f32> = out1
        .samples
        .iter()
        .skip(frames / 2)
        .step_by(2)
        .copied()
        .collect();
    let r_out: Vec<f32> = out1
        .samples
        .iter()
        .skip(frames / 2 + 1)
        .step_by(2)
        .copied()
        .collect();
    let l_in: Vec<f32> = stereo_clean
        .iter()
        .skip(frames / 2)
        .step_by(2)
        .copied()
        .collect();
    let r_in: Vec<f32> = stereo_clean
        .iter()
        .skip(frames / 2 + 1)
        .step_by(2)
        .copied()
        .collect();
    let ratio_in_db = mag_diff_db(rms_f64(&r_in), rms_f64(&l_in));
    let ratio_out_db = mag_diff_db(rms_f64(&r_out), rms_f64(&l_out));
    let image_err = (ratio_out_db - ratio_in_db).abs();
    assert!(
        image_err < 0.5,
        "stereo image error={image_err:.3} dB >= 0.5"
    );

    // Anti-phase (L = -R) with pauses must NOT cancel under max-channel linked gain
    let mut anti = Vec::with_capacity(frames * 2);
    let mut in_phase = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let is_pause = i < frames / 4;
        let s = if is_pause {
            0.0
        } else {
            0.3 * tone_sample(1_000.0, SR_48K, i)
        };
        let n = 0.03 * rng.next_normal();
        let l = (s + n) as f32;
        anti.push(l);
        anti.push(-l);
        in_phase.push(l);
        in_phase.push(l);
    }
    let anti_out = restore_voice_pcm(&anti, SR_48K, 2, &cfg, None).unwrap();
    let inph_out = restore_voice_pcm(&in_phase, SR_48K, 2, &cfg, None).unwrap();
    let anti_rms = rms_f64(&anti_out.samples[frames / 2..]);
    let inph_rms = rms_f64(&inph_out.samples[frames / 2..]);
    assert!(anti_rms > 0.15, "anti-phase collapsed: {anti_rms}");
    assert!(
        (anti_rms - inph_rms).abs() < 1e-5,
        "anti-phase rms {anti_rms} diverged from in-phase {inph_rms}"
    );

    // One-side silence (L = voice + noise, R = 0) preserves L and keeps R exact zero
    let mut one_side = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let is_pause = i < frames / 4;
        let s = if is_pause {
            0.0
        } else {
            0.3 * tone_sample(1_000.0, SR_48K, i)
        };
        one_side.push((s + 0.03 * rng.next_normal()) as f32);
        one_side.push(0.0);
    }
    let one_out = restore_voice_pcm(&one_side, SR_48K, 2, &cfg, None).unwrap();
    let one_l_out: Vec<f32> = one_out
        .samples
        .iter()
        .skip(frames / 2)
        .step_by(2)
        .copied()
        .collect();
    let one_r_out: Vec<f32> = one_out
        .samples
        .iter()
        .skip(frames / 2 + 1)
        .step_by(2)
        .copied()
        .collect();
    assert!(rms_f64(&one_l_out) > 0.15, "one-side L collapsed");
    assert!(
        one_r_out.iter().all(|&s| s == 0.0 && !s.is_sign_negative()),
        "one-side R leaked"
    );

    // Unlinked stereo + 4ch / 8ch smoke
    let mut cfg_unlinked = cfg.clone();
    cfg_unlinked.spectral_denoise.link_stereo_gain = false;
    let out_unl = restore_voice_pcm(&stereo_in, SR_48K, 2, &cfg_unlinked, None).unwrap();
    assert!(out_unl.samples.iter().all(|s| s.is_finite()));

    for &ch in &[4usize, 8usize] {
        let buf = vec![0.1_f32; 2_048 * ch];
        let o = restore_voice_pcm(&buf, SR_48K, ch, &cfg, None).unwrap();
        assert_eq!(o.samples.len(), buf.len());
    }

    // Silence input -> all +0.0, zero reductions
    let full_cfg = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig::default(),
        hum_removal: HumRemovalConfig {
            enabled: true,
            ..HumRemovalConfig::default()
        },
        de_plosive: DePlosiveConfig {
            enabled: true,
            ..DePlosiveConfig::default()
        },
        de_esser: DeEsserConfig {
            enabled: true,
            ..DeEsserConfig::default()
        },
    };
    let silence = vec![0.0_f32; 4_096 * 2];
    let sil_out = restore_voice_pcm(&silence, SR_48K, 2, &full_cfg, None).unwrap();
    assert!(sil_out
        .samples
        .iter()
        .all(|&s| s == 0.0 && !s.is_sign_negative()));
    assert_eq!(sil_out.report.max_de_plosive_reduction_db, 0.0);
    assert_eq!(sil_out.report.max_de_esser_reduction_db, 0.0);

    // Very short buffers with ALL stages enabled
    for &len in &[1usize, 7, 128, 500] {
        let short: Vec<f32> = (0..len)
            .map(|i| (0.25 * tone_sample(1_000.0, SR_48K, i)) as f32)
            .collect();
        let o = restore_voice_pcm(&short, SR_48K, 1, &full_cfg, None).unwrap();
        assert_eq!(o.samples.len(), len);
        assert!(o.samples.iter().all(|s| s.is_finite()));
    }

    println!(
        "[S5 STEREO] snr_gain=+{snr_gain:.2} dB | L/R ratio err={image_err:.3} dB | bit-exact=OK | antiphase=OK"
    );
}

#[test]
fn scenario_6_validation_guards_endpoints_and_budget() {
    let base_ok = vec![0.1_f32; 2_048];
    let cfg_ok = VoiceRestorationConfig::default();

    fn assert_invalid<T: std::fmt::Debug>(r: Result<T, AudioDspError>, label: &str) {
        assert!(
            matches!(r, Err(AudioDspError::InvalidConfig(_))),
            "expected InvalidConfig for {label}, got {r:?}"
        );
    }

    // Empty / sample rate / channels / alignment / non-finite
    assert_invalid(restore_voice_pcm(&[], SR_48K, 1, &cfg_ok, None), "empty");
    assert_invalid(
        estimate_noise_profile(&[], SR_48K, 1, 1024),
        "profile empty",
    );
    assert_invalid(restore_voice_pcm(&base_ok, 0, 1, &cfg_ok, None), "sr=0");
    assert_invalid(
        restore_voice_pcm(&base_ok, 7_999, 1, &cfg_ok, None),
        "sr=7999",
    );
    assert_invalid(
        restore_voice_pcm(&base_ok, 192_001, 1, &cfg_ok, None),
        "sr=192001",
    );
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 0, &cfg_ok, None),
        "ch=0",
    );
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 9, &cfg_ok, None),
        "ch=9",
    );
    assert_invalid(
        restore_voice_pcm(&[0.1, 0.2, 0.3], SR_48K, 2, &cfg_ok, None),
        "odd stereo",
    );

    for &bad in &[f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let mut s = base_ok.clone();
        s[10] = bad;
        assert_invalid(
            restore_voice_pcm(&s, SR_48K, 1, &cfg_ok, None),
            "nonfinite sample",
        );
        assert_invalid(
            estimate_noise_profile(&s, SR_48K, 1, 1024),
            "nonfinite profile sample",
        );
    }

    // Budget guard: reject MAX_RESTORE_SAMPLES + 1 immediately without allocating full copy if possible
    // (Single allocation ~230 MB on test runner? Check carefully — wait: build slice view safely!)
    let oversized = vec![0.0_f32; MAX_RESTORE_SAMPLES + 1];
    assert_invalid(
        restore_voice_pcm(&oversized, SR_48K, 1, &cfg_ok, None),
        "exceeds MAX_RESTORE_SAMPLES",
    );
    drop(oversized);

    // Parameter bounds & NaN/Inf
    let mut bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.fft_size = 1000;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "fft not pow2",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.fft_size = 128;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "fft too small",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.reduction_db = 36.1;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "reduction>36",
    );
    bad_cfg.spectral_denoise.reduction_db = f64::NAN;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "reduction NaN",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.sensitivity = 0.4;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "sensitivity<0.5",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.smoothing = 0.99;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "smoothing>0.98",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.spectral_floor_db = -61.0;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "floor<-60",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.auto_noise_percentile = 0.6;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "percentile>0.5",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.spectral_denoise.auto_noise_floor = false;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "no profile and auto=false with reduction>0",
    );

    bad_cfg = cfg_ok.clone();
    bad_cfg.hum_removal.harmonics = 0;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "harmonics=0",
    );
    bad_cfg.hum_removal.harmonics = 6;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "harmonics=6",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.hum_removal.q = f64::INFINITY;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "hum q inf",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.hum_removal.stages = 0;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "hum stages=0",
    );

    // De-plosive & De-esser invalid cases
    bad_cfg = cfg_ok.clone();
    bad_cfg.de_plosive.cutoff_hz = 250.0;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "plosive cutoff>200",
    );
    bad_cfg = cfg_ok.clone();
    bad_cfg.de_esser.low_hz = 8_000.0;
    bad_cfg.de_esser.high_hz = 7_000.0;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &bad_cfg, None),
        "deesser reversed band",
    );
    // 8 kHz with de-esser enabled must reject (nyquist=4000)
    bad_cfg = cfg_ok.clone();
    bad_cfg.de_esser.enabled = true;
    assert_invalid(
        restore_voice_pcm(&base_ok, 8_000, 1, &bad_cfg, None),
        "deesser enabled @8k",
    );
    // 16 kHz with high_hz=10000 enabled must reject (nyquist*0.95=7600)
    assert_invalid(
        restore_voice_pcm(&base_ok, 16_000, 1, &bad_cfg, None),
        "deesser high_hz @16k",
    );

    // Bad NoiseProfile checks
    let good_p = estimate_noise_profile(&base_ok, SR_48K, 1, 1024).unwrap();
    let mut bad_p = good_p.clone();
    bad_p.sample_rate_hz = 44_100;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &cfg_ok, Some(&bad_p)),
        "profile sr mismatch",
    );
    bad_p = good_p.clone();
    bad_p.fft_size = 512;
    bad_p.bin_power = vec![0.0; 257];
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &cfg_ok, Some(&bad_p)),
        "profile fft mismatch",
    );
    bad_p = good_p.clone();
    bad_p.bin_power.pop();
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &cfg_ok, Some(&bad_p)),
        "profile len mismatch",
    );
    bad_p = good_p.clone();
    bad_p.bin_power[0] = -0.1;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &cfg_ok, Some(&bad_p)),
        "profile neg bin",
    );
    bad_p = good_p.clone();
    bad_p.frame_count = 0;
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &cfg_ok, Some(&bad_p)),
        "profile 0 frames",
    );
    let custom_bad = NoiseProfile {
        sample_rate_hz: SR_48K,
        fft_size: 1024,
        bin_power: vec![f64::NAN; 513],
        frame_count: 1,
    };
    assert_invalid(
        restore_voice_pcm(&base_ok, SR_48K, 1, &cfg_ok, Some(&custom_bad)),
        "profile nan bin",
    );

    // Valid endpoints (8k, 44.1k, 192k, ch=1/8, reduction=0/36)
    for &sr in &[8_000u32, 44_100, 192_000] {
        let mut c = cfg_ok.clone();
        c.de_esser.enabled = false;
        c.spectral_denoise.reduction_db = 36.0;
        let out = restore_voice_pcm(&base_ok, sr, 1, &c, None).expect("valid sr endpoint");
        assert!(out.samples.iter().all(|s| s.is_finite()));
    }
    // All-zero noise profile learning must succeed and not produce NaN when applied
    let zero_tone = vec![0.0_f32; 2_048];
    let zero_profile = estimate_noise_profile(&zero_tone, SR_48K, 1, 1024).unwrap();
    assert!(zero_profile.bin_power.iter().all(|&p| p == 0.0));
    let out_zp = restore_voice_pcm(&base_ok, SR_48K, 1, &cfg_ok, Some(&zero_profile)).unwrap();
    assert!(out_zp.samples.iter().all(|s| s.is_finite()));

    println!("[S6 VALIDATION] all invalid guards rejected + valid endpoints & zero-profile OK");
}

#[test]
fn scenario_7_full_combined_multi_stage_restoration() {
    let frames = SR_48K as usize * 2; // 2.0 s stereo
    let mut rng = GaussianRng::new(0x1272_F00D);
    let burst_start = (SR_48K as f64 * 0.45) as usize;
    let burst_end = (SR_48K as f64 * 0.70) as usize;

    let mut input = Vec::with_capacity(frames * 2);
    let mut clean_l = Vec::with_capacity(frames);
    let mut clean_r = Vec::with_capacity(frames);

    for i in 0..frames {
        let is_pause = i < (SR_48K as f64 * 0.20) as usize
            || (i >= (SR_48K as f64 * 1.15) as usize && i < (SR_48K as f64 * 1.40) as usize);
        let voice_base = if is_pause {
            0.0
        } else {
            0.18 * tone_sample(440.0, SR_48K, i) + 0.14 * tone_sample(1_000.0, SR_48K, i)
        };
        let hum = 0.08 * tone_sample(50.0, SR_48K, i)
            + 0.04 * tone_sample(100.0, SR_48K, i)
            + 0.025 * tone_sample(150.0, SR_48K, i);
        let pop = if i >= burst_start && i < burst_end {
            0.55 * tone_sample(60.0, SR_48K, i)
        } else {
            0.0
        };
        let sib = if i >= burst_start && i < burst_end {
            0.38 * tone_sample(7_000.0, SR_48K, i)
        } else {
            0.0
        };

        let cl = voice_base * 1.0;
        let cr = voice_base * 0.55; // ~5.2 dB stereo pan difference
        clean_l.push(cl as f32);
        clean_r.push(cr as f32);

        let nl = 0.035 * rng.next_normal();
        let nr = 0.035 * rng.next_normal();
        input.push((cl + hum + pop + sib + nl) as f32);
        input.push((cr + hum + pop + sib + nr) as f32);
    }

    let cfg = VoiceRestorationConfig {
        spectral_denoise: SpectralDenoiseConfig {
            enabled: true,
            reduction_db: 20.0,
            sensitivity: 1.5,
            smoothing: 0.80,
            spectral_floor_db: -24.0,
            auto_noise_floor: true,
            auto_noise_percentile: 0.15,
            link_stereo_gain: true,
            ..SpectralDenoiseConfig::default()
        },
        hum_removal: HumRemovalConfig {
            enabled: true,
            fundamental: PowerLineFrequency::Hz50,
            harmonics: 5,
            q: 20.0,
            stages: 2,
        },
        de_plosive: DePlosiveConfig {
            enabled: true,
            cutoff_hz: 110.0,
            threshold_db: -24.0,
            max_reduction_db: 18.0,
            attack_ms: 2.0,
            release_ms: 60.0,
        },
        de_esser: DeEsserConfig {
            enabled: true,
            low_hz: 4_000.0,
            high_hz: 10_000.0,
            threshold_db: -24.0,
            ratio: 6.0,
            max_reduction_db: 12.0,
            attack_ms: 1.0,
            release_ms: 35.0,
        },
    };

    let res = restore_voice_pcm(&input, SR_48K, 2, &cfg, None).expect("combined restore");
    let res2 = restore_voice_pcm(&input, SR_48K, 2, &cfg, None).expect("combined restore 2");
    assert_eq!(res.samples.len(), input.len());
    assert!(res.samples.iter().all(|s| s.is_finite() && s.abs() < 2.0));
    assert_eq!(res.samples, res2.samples);

    assert!(res.report.processed_stft_frames > 0);
    assert!(res.report.used_auto_noise_profile);
    assert_eq!(res.report.applied_hum_harmonics_hz.len(), 5);
    assert!(res.report.max_de_plosive_reduction_db >= 8.0);
    assert!(res.report.max_de_esser_reduction_db >= 6.0);

    // Pause segment (1.15..1.40s) should be much quieter than input
    let p_s = (SR_48K as f64 * 1.15) as usize * 2;
    let p_e = (SR_48K as f64 * 1.40) as usize * 2;
    let pause_att = -mag_diff_db(rms_f64(&input[p_s..p_e]), rms_f64(&res.samples[p_s..p_e]));
    assert!(
        pause_att >= 12.0,
        "combined pause att={pause_att:.2} dB < 12"
    );

    // Voice region (1.50..1.90s) preserves 440Hz/1kHz and stereo L/R balance
    let v_s = (SR_48K as f64 * 1.50) as usize;
    let v_e = (SR_48K as f64 * 1.90) as usize;
    let out_l: Vec<f32> = res.samples.iter().step_by(2).copied().collect();
    let out_r: Vec<f32> = res.samples.iter().skip(1).step_by(2).copied().collect();
    for &vf in &[440.0, 1_000.0] {
        let loss = -mag_diff_db(
            goertzel_mag(&clean_l[v_s..v_e], SR_48K, vf),
            goertzel_mag(&out_l[v_s..v_e], SR_48K, vf),
        );
        assert!(loss < 2.5, "combined voice {vf}Hz loss={loss:.2} dB");
    }
    let ratio_in = mag_diff_db(rms_f64(&clean_r[v_s..v_e]), rms_f64(&clean_l[v_s..v_e]));
    let ratio_out = mag_diff_db(rms_f64(&out_r[v_s..v_e]), rms_f64(&out_l[v_s..v_e]));
    assert!(
        (ratio_out - ratio_in).abs() < 1.0,
        "combined L/R drift={:.2} dB",
        (ratio_out - ratio_in).abs()
    );

    // Direct validate(0) check on DePlosiveConfig / DeEsserConfig
    assert!(matches!(
        DePlosiveConfig::default().validate(0),
        Err(AudioDspError::InvalidConfig(_))
    ));
    assert!(matches!(
        DeEsserConfig::default().validate(0),
        Err(AudioDspError::InvalidConfig(_))
    ));

    // Burst 60 Hz pop & 7 kHz sibilance should both be attenuated cleanly
    let b_in_l: Vec<f32> = input.iter().step_by(2).copied().collect();
    let bm_s = burst_start + 4_800;
    let pop_att = -mag_diff_db(
        goertzel_mag(&b_in_l[bm_s..burst_end], SR_48K, 60.0),
        goertzel_mag(&out_l[bm_s..burst_end], SR_48K, 60.0),
    );
    assert!(pop_att >= 8.0, "combined 60Hz pop att={pop_att:.2} dB");
    let sib_att = -mag_diff_db(
        goertzel_mag(&b_in_l[bm_s..burst_end], SR_48K, 7_000.0),
        goertzel_mag(&out_l[bm_s..burst_end], SR_48K, 7_000.0),
    );
    assert!(sib_att >= 6.0, "combined 7kHz att={sib_att:.2} dB");

    println!(
        "[S7 COMBINED] pause_att={pause_att:.2} dB | pop_att={pop_att:.2} dB | sib_att={sib_att:.2} dB | pop_rep={:.2} dB | ess_rep={:.2} dB | L/R drift={:.3} dB",
        res.report.max_de_plosive_reduction_db,
        res.report.max_de_esser_reduction_db,
        (ratio_out - ratio_in).abs()
    );
}
