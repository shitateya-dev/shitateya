use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use shitateya_core::features::audio_dsp::adapters::FfmpegAudioProcessor;
use shitateya_core::features::audio_dsp::application::flows::AudioDspFlows;
use shitateya_core::features::audio_dsp::application::ports::AudioAnalysisWindow;
use shitateya_core::features::audio_dsp::domain::{
    builtin_audio_dsp_presets, compute_eq_frequency_response, AudioDspChain, AudioDspError,
    AudioDspPresetId, AutomationCurve, AutomationPoint, CompressorConfig, DelayConfig,
    DynamicsConfig, EqBand, LimiterConfig, NoiseGateConfig, NoiseReductionConfig,
    ParametricEq6Band, PitchTimeConfig, ReverbConfig, SpatialConfig,
};
use shitateya_core::media_binaries::{media_command, MediaBinary};

static SCENARIO_SEQ: AtomicU32 = AtomicU32::new(1);

struct TempAudioDspDir {
    root: PathBuf,
}

impl TempAudioDspDir {
    fn new(label: &str) -> Self {
        let seq = SCENARIO_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_audio_dsp_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("temp audio_dsp scenario directory should be created");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TempAudioDspDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn generate_lavfi_wav(path: &Path, lavfi_graph: &str) {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("ffmpeg binary should resolve");
    let output = cmd
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            lavfi_graph,
            "-c:a",
            "pcm_s16le",
            "-ar",
            "48000",
            "-ac",
            "2",
        ])
        .arg(path)
        .output()
        .expect("ffmpeg should run to generate test wav");
    assert!(
        output.status.success(),
        "ffmpeg wav generation failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn generate_filter_complex_wav(path: &Path, filter_complex: &str, duration_sec: f64) {
    let mut cmd = media_command(MediaBinary::Ffmpeg).expect("ffmpeg binary should resolve");
    let output = cmd
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-filter_complex",
            filter_complex,
            "-map",
            "[out]",
            "-t",
            &format!("{duration_sec:.3}"),
            "-c:a",
            "pcm_s16le",
            "-ar",
            "48000",
            "-ac",
            "2",
        ])
        .arg(path)
        .output()
        .expect("ffmpeg should run to generate composite wav");
    assert!(
        output.status.success(),
        "ffmpeg composite wav generation failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn scenario_six_band_parametric_eq_shapes_real_frequency_spectrum_and_matches_curve() {
    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        return;
    }

    let tmp = TempAudioDspDir::new("eq_6band");
    let input = tmp.path("composite_3tone.wav");
    let output = tmp.path("composite_eq_out.wav");

    // Combine 80 Hz rumble + 1000 Hz mid reference + 7000 Hz brilliance tone
    generate_filter_complex_wav(
        &input,
        "sine=frequency=80:sample_rate=48000:duration=1.2,volume=0.25[low];\
         sine=frequency=1000:sample_rate=48000:duration=1.2,volume=0.25[mid];\
         sine=frequency=7000:sample_rate=48000:duration=1.2,volume=0.20[high];\
         [low][mid][high]amix=inputs=3:normalize=0,aformat=channel_layouts=stereo[out]",
        1.2,
    );
    let source_bytes_before = fs::read(&input).expect("read original wav");

    let processor = FfmpegAudioProcessor;
    let flows = AudioDspFlows::new(&processor);

    let baseline = flows
        .analyze_spectrum(input.to_str().unwrap(), None, None)
        .expect("baseline spectrum analysis should succeed");
    let base_bass = baseline
        .analysis
        .band_energy_db("Bass")
        .expect("Bass band must exist");
    let base_brilliance = baseline
        .analysis
        .band_energy_db("Brilliance")
        .expect("Brilliance band must exist");

    let mut eq = ParametricEq6Band {
        enabled: true,
        ..ParametricEq6Band::default()
    };
    // Cut low rumble aggressively with HPF @ 260 Hz, boost 7 kHz brilliance with HighShelf
    *eq.high_pass_mut() = EqBand::high_pass(260.0, 0.707, true);
    *eq.high_shelf_mut() = EqBand::high_shelf(5_000.0, 10.0, 0.707, true);

    let chain = AudioDspChain {
        eq: eq.clone(),
        ..AudioDspChain::default()
    };

    // Verify pure theoretical RBJ biquad frequency response curve aligns with settings
    let curve = compute_eq_frequency_response(&eq, 48_000, &[80.0, 1_000.0, 7_000.0]);
    assert!(
        curve[0].magnitude_db < -15.0,
        "HPF @ 260 Hz should heavily attenuate 80 Hz, got {:.2} dB",
        curve[0].magnitude_db
    );
    assert!(
        curve[2].magnitude_db > 6.0,
        "HighShelf +10 dB @ 5 kHz should boost 7 kHz, got {:.2} dB",
        curve[2].magnitude_db
    );

    let outcome = flows
        .apply_chain(input.to_str().unwrap(), output.to_str().unwrap(), &chain)
        .expect("EQ chain should process cleanly");

    // Non-destructive guarantee: original source file is completely untouched
    assert_eq!(
        fs::read(&input).expect("re-read original wav"),
        source_bytes_before,
        "source audio must never be modified by non-destructive DSP processing"
    );

    let processed_bass = outcome
        .metrics
        .band_energy_db("Bass")
        .expect("Bass band must exist");
    let processed_brilliance = outcome
        .metrics
        .band_energy_db("Brilliance")
        .expect("Brilliance band must exist");

    assert!(
        processed_bass < base_bass - 12.0,
        "expected Bass (80 Hz) energy to drop by >12 dB (base={base_bass:.2} dB, after={processed_bass:.2} dB)"
    );
    assert!(
        processed_brilliance > base_brilliance + 5.0,
        "expected Brilliance (7 kHz) energy to rise by >5 dB (base={base_brilliance:.2} dB, after={processed_brilliance:.2} dB)"
    );
}

#[test]
fn scenario_dynamics_compressor_limiter_gate_and_noise_reduction_control_levels() {
    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        return;
    }

    let tmp = TempAudioDspDir::new("dynamics_nr");
    let processor = FfmpegAudioProcessor;
    let flows = AudioDspFlows::new(&processor);

    // Part A: Hot 1 kHz sine wave (0.90 full-scale peak ≈ -0.92 dBFS) compressed and brickwall-limited at -8 dBFS
    let hot_input = tmp.path("hot_sine.wav");
    let limited_output = tmp.path("hot_limited.wav");
    generate_lavfi_wav(
        &hot_input,
        "aevalsrc=0.90*sin(2*PI*1000*t)|0.90*sin(2*PI*1000*t):s=48000:d=1.0",
    );

    let hot_base = flows
        .analyze_spectrum(hot_input.to_str().unwrap(), None, None)
        .expect("hot baseline analysis");
    assert!(
        hot_base.analysis.peak_db > -2.0,
        "hot source should peak near -1 dBFS, got {:.2} dB",
        hot_base.analysis.peak_db
    );

    let dynamics_chain = AudioDspChain {
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig::default(),
            compressor: CompressorConfig {
                enabled: true,
                threshold_db: -24.0,
                ratio: 6.0,
                attack_ms: 5.0,
                release_ms: 80.0,
                knee_db: 4.0,
                makeup_gain_db: 0.0,
                mix: 1.0,
            },
            limiter: LimiterConfig {
                enabled: true,
                ceiling_db: -8.0,
                attack_ms: 3.0,
                release_ms: 40.0,
            },
        },
        ..AudioDspChain::default()
    };

    let limited = flows
        .apply_chain(
            hot_input.to_str().unwrap(),
            limited_output.to_str().unwrap(),
            &dynamics_chain,
        )
        .expect("compressor + limiter should process cleanly");

    assert!(
        limited.metrics.rms_db < hot_base.analysis.rms_db - 6.0,
        "compressor should reduce RMS by >6 dB (base={:.2} dB, after={:.2} dB)",
        hot_base.analysis.rms_db,
        limited.metrics.rms_db
    );
    assert!(
        limited.metrics.peak_db <= -7.4,
        "brickwall limiter at -8 dBFS must cap peak <= -7.4 dBFS, got {:.2} dBFS",
        limited.metrics.peak_db
    );

    // Part B: Low-level white noise floor attenuated by Noise Gate + FFT Noise Reduction
    let noise_input = tmp.path("noise_floor.wav");
    let denoised_output = tmp.path("noise_cleaned.wav");
    generate_lavfi_wav(
        &noise_input,
        "anoisesrc=color=white:sample_rate=48000:amplitude=0.025:duration=1.2",
    );

    let noise_base = flows
        .analyze_spectrum(noise_input.to_str().unwrap(), None, None)
        .expect("noise baseline analysis");

    let cleanup_chain = AudioDspChain {
        noise_reduction: NoiseReductionConfig {
            enabled: true,
            reduction_db: 20.0,
            noise_floor_db: -25.0,
            track_noise: true,
        },
        dynamics: DynamicsConfig {
            noise_gate: NoiseGateConfig {
                enabled: true,
                threshold_db: -20.0,
                ratio: 8.0,
                attack_ms: 5.0,
                release_ms: 60.0,
                range_db: -24.0,
            },
            compressor: CompressorConfig::default(),
            limiter: LimiterConfig::default(),
        },
        ..AudioDspChain::default()
    };

    let cleaned = flows
        .apply_chain(
            noise_input.to_str().unwrap(),
            denoised_output.to_str().unwrap(),
            &cleanup_chain,
        )
        .expect("noise reduction + gate should process cleanly");

    assert!(
        cleaned.metrics.rms_db < noise_base.analysis.rms_db - 10.0,
        "noise gate + FFT denoiser should reduce noise floor by >10 dB (base={:.2} dB, after={:.2} dB)",
        noise_base.analysis.rms_db,
        cleaned.metrics.rms_db
    );
}

#[test]
fn scenario_spatial_reverb_and_delay_create_measurable_tails_after_tone_burst() {
    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        return;
    }

    let tmp = TempAudioDspDir::new("spatial");
    let burst_input = tmp.path("burst_then_silence.wav");
    let reverb_output = tmp.path("burst_reverb.wav");
    let delay_output = tmp.path("burst_delay.wav");

    // 0.30s full-level tone burst (0.65 peak ≈ -3.7 dBFS) followed by 1.50s of digital silence
    generate_filter_complex_wav(
        &burst_input,
        "aevalsrc=0.65*sin(2*PI*880*t):s=48000:d=0.30[burst];\
         anullsrc=r=48000:cl=stereo:d=1.50[sil];\
         [burst]aformat=channel_layouts=stereo[bst];\
         [bst][sil]concat=n=2:v=0:a=1[out]",
        1.8,
    );

    let processor = FfmpegAudioProcessor;
    let flows = AudioDspFlows::new(&processor);
    let tail_window = Some(AudioAnalysisWindow {
        start_sec: Some(0.45),
        end_sec: Some(1.05),
    });

    let dry_tail = flows
        .analyze_spectrum(burst_input.to_str().unwrap(), tail_window, None)
        .expect("dry tail analysis");
    assert!(
        dry_tail.analysis.rms_db < -90.0,
        "dry tail window should be silent, got {:.2} dBFS",
        dry_tail.analysis.rms_db
    );

    // Apply lush hall reverb and verify reverberation tail fills the silent region
    let reverb_chain = AudioDspChain {
        spatial: SpatialConfig {
            reverb: ReverbConfig {
                enabled: true,
                room_size: 0.90,
                decay_sec: 2.2,
                pre_delay_ms: 30.0,
                damping: 0.25,
                wet_mix: 0.65,
            },
            delay: DelayConfig::default(),
        },
        ..AudioDspChain::default()
    };
    flows
        .apply_chain(
            burst_input.to_str().unwrap(),
            reverb_output.to_str().unwrap(),
            &reverb_chain,
        )
        .expect("reverb should process cleanly");

    let reverb_tail = flows
        .analyze_spectrum(reverb_output.to_str().unwrap(), tail_window, None)
        .expect("reverb tail analysis");
    assert!(
        reverb_tail.analysis.rms_db > -45.0,
        "reverb should produce measurable reflection tail energy in [0.45s, 1.05s], got {:.2} dBFS",
        reverb_tail.analysis.rms_db
    );

    // Apply feedback delay (350 ms) and verify discrete echoes appear in the silent tail
    let delay_chain = AudioDspChain {
        spatial: SpatialConfig {
            reverb: ReverbConfig::default(),
            delay: DelayConfig {
                enabled: true,
                delay_ms: 350.0,
                feedback: 0.50,
                wet_mix: 0.55,
            },
        },
        ..AudioDspChain::default()
    };
    flows
        .apply_chain(
            burst_input.to_str().unwrap(),
            delay_output.to_str().unwrap(),
            &delay_chain,
        )
        .expect("delay should process cleanly");

    let delay_tail = flows
        .analyze_spectrum(delay_output.to_str().unwrap(), tail_window, None)
        .expect("delay tail analysis");
    assert!(
        delay_tail.analysis.rms_db > -40.0,
        "delay should produce measurable echo repeats in [0.45s, 1.05s], got {:.2} dBFS",
        delay_tail.analysis.rms_db
    );
}

#[test]
fn scenario_pitch_shift_and_time_stretch_adjust_frequency_and_duration_independently() {
    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        return;
    }

    let tmp = TempAudioDspDir::new("pitch_time");
    let source = tmp.path("a4_440hz.wav");
    let pitch_shifted = tmp.path("e5_659hz.wav");
    let time_stretched = tmp.path("a4_fast.wav");

    generate_lavfi_wav(
        &source,
        "sine=frequency=440:sample_rate=48000:duration=1.6,volume=0.5",
    );

    let processor = FfmpegAudioProcessor;
    let flows = AudioDspFlows::new(&processor);

    let base = flows
        .analyze_spectrum(source.to_str().unwrap(), None, None)
        .expect("baseline pitch analysis");
    let base_freq = base
        .analysis
        .dominant_frequency_hz
        .expect("baseline dominant frequency must be detected");
    assert!(
        (base_freq - 440.0).abs() < 10.0,
        "baseline tone should measure ~440 Hz, got {base_freq:.2} Hz"
    );

    // Pitch shift up +7 semitones (A4 -> E5 ≈ 659.25 Hz) while preserving 1.6s duration
    let pitch_chain = AudioDspChain {
        pitch_time: PitchTimeConfig {
            enabled: true,
            pitch_semitones: 7.0,
            time_stretch: 1.0,
        },
        ..AudioDspChain::default()
    };
    let pitched = flows
        .apply_chain(
            source.to_str().unwrap(),
            pitch_shifted.to_str().unwrap(),
            &pitch_chain,
        )
        .expect("pitch shift should process cleanly");
    let expected_e5 = 440.0 * 2.0_f64.powf(7.0 / 12.0);
    let measured_freq = pitched
        .metrics
        .dominant_frequency_hz
        .expect("pitched dominant frequency must be detected");
    assert!(
        (measured_freq - expected_e5).abs() < 18.0,
        "expected +7 semitone pitch shift near {expected_e5:.1} Hz, got {measured_freq:.1} Hz"
    );
    assert!(
        (pitched.metrics.duration_sec - 1.6).abs() < 0.18,
        "pure pitch shift should preserve ~1.6s duration, got {:.3}s",
        pitched.metrics.duration_sec
    );

    // Time stretch 1.5x faster with 0 semitones: duration ~1.07s, pitch stays ~440 Hz
    let stretch_chain = AudioDspChain {
        pitch_time: PitchTimeConfig {
            enabled: true,
            pitch_semitones: 0.0,
            time_stretch: 1.5,
        },
        ..AudioDspChain::default()
    };
    let stretched = flows
        .apply_chain(
            source.to_str().unwrap(),
            time_stretched.to_str().unwrap(),
            &stretch_chain,
        )
        .expect("time stretch should process cleanly");
    let stretched_freq = stretched
        .metrics
        .dominant_frequency_hz
        .expect("stretched dominant frequency must be detected");
    assert!(
        (stretched_freq - 440.0).abs() < 15.0,
        "pure time stretch should preserve ~440 Hz pitch, got {stretched_freq:.1} Hz"
    );
    let expected_dur = 1.6 / 1.5;
    assert!(
        (stretched.metrics.duration_sec - expected_dur).abs() < 0.15,
        "1.5x time stretch should yield ~{expected_dur:.2}s duration, got {:.3}s",
        stretched.metrics.duration_sec
    );
}

#[test]
fn scenario_volume_and_pan_automation_curves_modulate_loudness_and_stereo_image_over_time() {
    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        return;
    }

    let tmp = TempAudioDspDir::new("automation");
    let source = tmp.path("steady_600hz.wav");
    let automated = tmp.path("automated_out.wav");

    generate_lavfi_wav(
        &source,
        "sine=frequency=600:sample_rate=48000:duration=2.0,volume=0.5",
    );

    let chain = AudioDspChain {
        volume_automation: AutomationCurve::new(vec![
            AutomationPoint {
                time_ms: 0,
                value: -18.0,
            },
            AutomationPoint {
                time_ms: 2_000,
                value: 0.0,
            },
        ]),
        pan_automation: AutomationCurve::new(vec![
            AutomationPoint {
                time_ms: 0,
                value: -1.0,
            },
            AutomationPoint {
                time_ms: 2_000,
                value: 1.0,
            },
        ]),
        ..AudioDspChain::default()
    };

    // Pure domain curve evaluation spot-check
    assert_eq!(chain.volume_automation.evaluate_at_ms(1_000), Some(-9.0));
    assert_eq!(chain.pan_automation.evaluate_at_ms(1_000), Some(0.0));

    let processor = FfmpegAudioProcessor;
    let flows = AudioDspFlows::new(&processor);
    flows
        .apply_chain(
            source.to_str().unwrap(),
            automated.to_str().unwrap(),
            &chain,
        )
        .expect("automation curves should process cleanly");

    let early = flows
        .analyze_spectrum(
            automated.to_str().unwrap(),
            Some(AudioAnalysisWindow {
                start_sec: Some(0.05),
                end_sec: Some(0.45),
            }),
            None,
        )
        .expect("early window analysis");
    let late = flows
        .analyze_spectrum(
            automated.to_str().unwrap(),
            Some(AudioAnalysisWindow {
                start_sec: Some(1.55),
                end_sec: Some(1.95),
            }),
            None,
        )
        .expect("late window analysis");

    assert!(
        late.analysis.rms_db > early.analysis.rms_db + 8.0,
        "volume ramp (-18 dB -> 0 dB) should make late window >8 dB louder (early={:.2} dB, late={:.2} dB)",
        early.analysis.rms_db,
        late.analysis.rms_db
    );

    let early_l = early.analysis.left_rms_db.expect("stereo left rms");
    let early_r = early.analysis.right_rms_db.expect("stereo right rms");
    let late_l = late.analysis.left_rms_db.expect("stereo left rms");
    let late_r = late.analysis.right_rms_db.expect("stereo right rms");

    assert!(
        early_l > early_r + 6.0,
        "early window should be panned hard left (L={early_l:.2} dB, R={early_r:.2} dB)"
    );
    assert!(
        late_r > late_l + 6.0,
        "late window should be panned hard right (L={late_l:.2} dB, R={late_r:.2} dB)"
    );
}

#[test]
fn scenario_studio_presets_and_validation_guardrails_work_end_to_end() {
    let processor = FfmpegAudioProcessor;
    let flows = AudioDspFlows::new(&processor);

    // All 6 studio presets must be registered, valid, and compile into active filter chains + EQ curves
    let all_presets = builtin_audio_dsp_presets();
    assert_eq!(all_presets.len(), 6);
    for preset in &all_presets {
        let inspected = flows
            .inspect_preset(preset.id, 64)
            .expect("every built-in preset must validate and compile");
        assert!(
            inspected.preview_plan.filter_plan.filter_chain.is_some(),
            "preset {} should produce an active FFmpeg filter chain",
            preset.name
        );
        assert_eq!(inspected.preview_plan.eq_response_curve.len(), 64);
    }

    // Validation & non-destructive guardrails
    let mut bad_chain = AudioDspChain::default();
    bad_chain.pitch_time.pitch_semitones = 24.0;
    assert!(matches!(
        flows.preview_chain_plan(&bad_chain, 32),
        Err(AudioDspError::InvalidConfig(_))
    ));

    let bad_curve = AudioDspChain {
        volume_automation: AutomationCurve::new(vec![
            AutomationPoint {
                time_ms: 500,
                value: 0.0,
            },
            AutomationPoint {
                time_ms: 500,
                value: -6.0,
            },
        ]),
        ..AudioDspChain::default()
    };
    assert!(matches!(
        flows.preview_chain_plan(&bad_curve, 32),
        Err(AudioDspError::InvalidConfig(_))
    ));

    assert!(matches!(
        flows.apply_chain("same.wav", "same.wav", &AudioDspChain::default()),
        Err(AudioDspError::InvalidConfig(_))
    ));
    assert!(matches!(
        flows.apply_preset_by_slug("in.wav", "out.wav", "non-existent-preset"),
        Err(AudioDspError::PresetNotFound(_))
    ));

    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        return;
    }

    // Apply contrasting real presets (Club Bass vs Lo-Fi Radio) to broadband pink noise
    let tmp = TempAudioDspDir::new("presets");
    let pink = tmp.path("pink_noise.wav");
    let club_out = tmp.path("club_bass.wav");
    let lofi_out = tmp.path("lofi_radio.wav");

    generate_lavfi_wav(
        &pink,
        "anoisesrc=color=pink:sample_rate=48000:amplitude=0.20:duration=1.0",
    );

    let club = flows
        .apply_preset(
            pink.to_str().unwrap(),
            club_out.to_str().unwrap(),
            AudioDspPresetId::ClubBass,
        )
        .expect("Club Bass preset should process cleanly");
    let lofi = flows
        .apply_preset_by_slug(
            pink.to_str().unwrap(),
            lofi_out.to_str().unwrap(),
            "lo-fi-radio",
        )
        .expect("Lo-Fi Radio preset should process cleanly by slug");

    let club_bass = club.metrics.band_energy_db("Bass").unwrap();
    let lofi_bass = lofi.metrics.band_energy_db("Bass").unwrap();
    let club_air = club.metrics.band_energy_db("Air").unwrap();
    let lofi_air = lofi.metrics.band_energy_db("Air").unwrap();

    assert!(
        club_bass > lofi_bass + 10.0,
        "Club Bass should have >10 dB more Bass energy than Lo-Fi Radio (club={club_bass:.2} dB, lofi={lofi_bass:.2} dB)"
    );
    assert!(
        club_air > lofi_air + 8.0,
        "Club Bass should have >8 dB more Air energy than band-limited Lo-Fi Radio (club={club_air:.2} dB, lofi={lofi_air:.2} dB)"
    );
}
