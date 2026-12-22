use std::f64::consts::PI;

use shitateya_core::features::timeline::adapters::{
    FfmpegVideoExporter, InMemoryTimelineRepository, RealTimelineFrameRenderer,
};
use shitateya_core::features::timeline::application::flows::TimelineFlows;
use shitateya_core::features::timeline::application::ports::BeatDetectionPort;
use shitateya_core::features::timeline::domain::{
    estimate_beats_from_mono_pcm, BeatDetectionOptions, DetectedBeats, TimelineError,
    TimelineMarker, TimelineMarkerKind, DEFAULT_BEAT_COLOR_HEX, DEFAULT_DOWNBEAT_COLOR_HEX,
};

const SAMPLE_RATE: u32 = 22_050;

/// Deterministic PRNG (xorshift64) for snare/hi-hat noise bursts so scenario tests are 100% reproducible.
struct DeterministicRng(u64);

impl DeterministicRng {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_f64(&mut self) -> f64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        ((x >> 11) as f64 / ((1u64 << 53) as f64)) * 2.0 - 1.0
    }
}

/// Synthesizes a realistic multi-instrument vocal + band track at an exact tempo:
/// - Kick drum on beats 1 (accented downbeat) & 3
/// - Snare drum on beats 2 & 4
/// - Busy 8th-note hi-hats on every on-beat AND offbeat (+0.5 beat)
/// - 4-bar chord progression (chord root + harmony shifting cleanly on every Bar 1)
/// - Syncopated bassline with offbeat anticipations
/// - Expressive vocal formant melody with 5.5 Hz vibrato, offbeat syllable accents, and volume swells
fn synthesize_vocal_band_track(
    bpm: f64,
    duration_sec: f64,
    lead_in_sec: f64,
    pickup_beats: usize,
) -> (Vec<f32>, Vec<f64>, Vec<f64>) {
    let total_samples = (duration_sec * f64::from(SAMPLE_RATE)).round() as usize;
    let mut mix = vec![0.0_f64; total_samples];
    let mut rng = DeterministicRng::new((bpm * 1000.0) as u64 ^ 0x9E37_79B9_7F4A_7C15);

    let beat_sec = 60.0 / bpm;
    let mut true_beats_ms = Vec::new();
    let mut true_downbeats_ms = Vec::new();

    // 4-bar chord roots (C2, G2, A1, F2) + mid chord tones changing on every Beat 1
    let bar_chords: [(f64, [f64; 3]); 4] = [
        (65.41, [261.63, 329.63, 392.00]), // C major
        (98.00, [293.66, 392.00, 493.88]), // G major
        (55.00, [220.00, 329.63, 440.00]), // A minor
        (87.31, [261.63, 349.23, 440.00]), // F major
    ];

    // Vocal melody scale notes with expressive offbeat entries and swells
    let vocal_freqs = [
        329.63, 392.00, 440.00, 523.25, 493.88, 392.00, 349.23, 329.63,
    ];

    let mut beat_idx = 0usize;
    loop {
        let beat_time = lead_in_sec + beat_idx as f64 * beat_sec;
        if beat_time >= duration_sec - 0.05 {
            break;
        }
        true_beats_ms.push(beat_time * 1_000.0);

        let is_pickup = beat_idx < pickup_beats;
        let shifted_idx = beat_idx.saturating_sub(pickup_beats);
        let beat_in_bar = if is_pickup {
            (4 - (pickup_beats - beat_idx) % 4) % 4
        } else {
            shifted_idx % 4
        };
        let bar_idx = if is_pickup { 0 } else { shifted_idx / 4 };
        if !is_pickup && beat_in_bar == 0 {
            true_downbeats_ms.push(beat_time * 1_000.0);
        }

        let (bass_root, chord_tones) = bar_chords[bar_idx % bar_chords.len()];
        let beat_start_sample = (beat_time * f64::from(SAMPLE_RATE)).round() as usize;

        // 1. Kick drum on Beat 1 (accented 1.05x) and Beat 3 (0.72x)
        if beat_in_bar == 0 || beat_in_bar == 2 {
            let amp = if beat_in_bar == 0 { 1.05 } else { 0.72 };
            let kick_len = (0.14 * f64::from(SAMPLE_RATE)) as usize;
            let mut phase = 0.0_f64;
            for offset in 0..kick_len {
                let s_idx = beat_start_sample + offset;
                if s_idx >= total_samples {
                    break;
                }
                let t = offset as f64 / f64::from(SAMPLE_RATE);
                let freq = 48.0 + 95.0 * (-t * 36.0).exp();
                phase += 2.0 * PI * freq / f64::from(SAMPLE_RATE);
                let env = (-t * 20.0).exp();
                let beater_click = (-t * 240.0).exp() * (2.0 * PI * 1_800.0 * t).sin() * 0.25;
                mix[s_idx] += amp * (phase.sin() * env + beater_click);
            }
        }

        // 2. Snare drum on Beats 2 and 4 (body ~210 Hz + broadband noise snap)
        if beat_in_bar == 1 || beat_in_bar == 3 {
            let snare_len = (0.12 * f64::from(SAMPLE_RATE)) as usize;
            let mut prev_noise = 0.0_f64;
            for offset in 0..snare_len {
                let s_idx = beat_start_sample + offset;
                if s_idx >= total_samples {
                    break;
                }
                let t = offset as f64 / f64::from(SAMPLE_RATE);
                let body = (2.0 * PI * 210.0 * t).sin() * (-t * 34.0).exp() * 0.45;
                let white = rng.next_f64();
                // Simple band-ish crack
                let snap = (white - 0.35 * prev_noise) * (-t * 28.0).exp() * 0.52;
                prev_noise = white;
                mix[s_idx] += body + snap;
            }
        }

        // 3. Busy 8th-note hi-hats (both on-beat and offbeat +0.5 — classic double-time trap!)
        for sub in 0..2usize {
            let hat_time = beat_time + (sub as f64) * 0.5 * beat_sec;
            let hat_start = (hat_time * f64::from(SAMPLE_RATE)).round() as usize;
            let hat_len = (0.045 * f64::from(SAMPLE_RATE)) as usize;
            let hat_amp = if sub == 1 { 0.34 } else { 0.22 };
            let mut prev_x = 0.0_f64;
            for offset in 0..hat_len {
                let s_idx = hat_start + offset;
                if s_idx >= total_samples {
                    break;
                }
                let t = offset as f64 / f64::from(SAMPLE_RATE);
                let white = rng.next_f64();
                // High-pass differentiated noise (bright hi-hat transient)
                let hp = white - prev_x;
                prev_x = white;
                let env = (-t * 85.0).exp();
                mix[s_idx] += hat_amp * hp * env;
            }
        }

        // 4. Bass guitar + harmonic guitar/piano pad (changes chord on Beat 1!)
        let beat_samples = (beat_sec * f64::from(SAMPLE_RATE)).round() as usize;
        for offset in 0..beat_samples {
            let s_idx = beat_start_sample + offset;
            if s_idx >= total_samples {
                break;
            }
            let t = offset as f64 / f64::from(SAMPLE_RATE);
            let bass_amp = if beat_in_bar == 0 { 0.42 } else { 0.24 };
            let bass_env = (1.0 - (-t * 60.0).exp()) * (-t * 4.5).exp();
            let bass = ((2.0 * PI * bass_root * t).sin()
                + 0.35 * (2.0 * PI * bass_root * 2.0 * t).sin())
                * bass_amp
                * bass_env;

            // Syncopated offbeat bass pluck on the "&" of beat 2 (double-time trap!)
            let sync_bass = if beat_in_bar == 1 && t >= 0.5 * beat_sec {
                let ts = t - 0.5 * beat_sec;
                let s_env = (-ts * 12.0).exp();
                (2.0 * PI * bass_root * 1.5 * ts).sin() * 0.26 * s_env
            } else {
                0.0
            };

            // Chord pad with fresh strum on Beat 1, softer sustain across beats 2-4
            let pad_env = if beat_in_bar == 0 {
                (1.0 - (-t * 45.0).exp()) * (-t * 1.8).exp() * 0.22
            } else {
                (-t * 2.2).exp() * 0.12
            };
            let chord: f64 = chord_tones
                .iter()
                .map(|&f| (2.0 * PI * f * t).sin() + 0.25 * (2.0 * PI * f * 2.0 * t).sin())
                .sum::<f64>()
                / chord_tones.len() as f64;

            mix[s_idx] += bass + sync_bass + chord * pad_env;
        }

        // 5. Expressive vocal melody with vibrato, offbeat syllable entries & volume swells!
        let vocal_freq = vocal_freqs[(bar_idx * 2 + beat_in_bar / 2) % vocal_freqs.len()];
        // Place vocal syllable starts intentionally OFF-BEAT (+0.35 or +0.5 beat) on alternating beats
        let vocal_offset_sec = if beat_in_bar % 2 == 1 {
            0.5 * beat_sec
        } else {
            0.25 * beat_sec
        };
        let vocal_start =
            ((beat_time + vocal_offset_sec) * f64::from(SAMPLE_RATE)).round() as usize;
        let vocal_len = (beat_sec * 0.85 * f64::from(SAMPLE_RATE)).round() as usize;
        let mut v_phase = 0.0_f64;
        for offset in 0..vocal_len {
            let s_idx = vocal_start + offset;
            if s_idx >= total_samples {
                break;
            }
            let t = offset as f64 / f64::from(SAMPLE_RATE);
            let frac = offset as f64 / vocal_len.max(1) as f64;
            // Swelling vocal loudness envelope (slow attack + crescendo + release)
            let swell = (PI * frac).sin().powf(0.8) * (0.35 + 0.20 * (2.0 * PI * 1.2 * t).sin());
            // 5.5 Hz vocal vibrato (±1.8% pitch wobble)
            let vibrato = 1.0 + 0.018 * (2.0 * PI * 5.5 * t).sin();
            v_phase += 2.0 * PI * (vocal_freq * vibrato) / f64::from(SAMPLE_RATE);
            let formant = v_phase.sin()
                + 0.65 * (2.0 * v_phase).sin()
                + 0.40 * (3.0 * v_phase).sin()
                + 0.20 * (4.0 * v_phase).sin();
            mix[s_idx] += formant * swell * 0.30;
        }

        beat_idx += 1;
    }

    // Soft-limit / normalize mix to [-0.92, 0.92]
    let peak = mix.iter().map(|v| v.abs()).fold(1e-6_f64, f64::max);
    let scale = 0.92 / peak;
    let pcm: Vec<f32> = mix.into_iter().map(|v| (v * scale) as f32).collect();
    (pcm, true_beats_ms, true_downbeats_ms)
}

fn nearest_error_ms(detected_ms: u32, truth_ms: &[f64]) -> f64 {
    truth_ms
        .iter()
        .map(|&t| (f64::from(detected_ms) - t).abs())
        .fold(f64::INFINITY, f64::min)
}

struct InMemoryPcmBeatDetector {
    samples: Vec<f32>,
    sample_rate: u32,
}

impl BeatDetectionPort for InMemoryPcmBeatDetector {
    fn detect_beats(
        &self,
        audio_path: &str,
        options: &BeatDetectionOptions,
    ) -> Result<DetectedBeats, TimelineError> {
        estimate_beats_from_mono_pcm(audio_path, &self.samples, self.sample_rate, options)
    }
}

#[test]
fn scenario_409_three_vocal_band_tempos_bpm_within_2pct_beats_within_50ms_and_downbeats_distinguished(
) {
    let cases = [
        ("slow_vocal_ballad_78bpm.wav", 78.0_f64, 24.0_f64),
        ("medium_vocal_band_117bpm.wav", 117.0_f64, 30.0_f64),
        ("fast_vocal_rock_148bpm.wav", 148.0_f64, 24.0_f64),
    ];

    for (name, true_bpm, duration_sec) in cases {
        let (pcm, true_beats_ms, true_downbeats_ms) =
            synthesize_vocal_band_track(true_bpm, duration_sec, 0.0, 0);

        let detected =
            estimate_beats_from_mono_pcm(name, &pcm, SAMPLE_RATE, &BeatDetectionOptions::default())
                .expect("beat detection must succeed");

        // 1. BPM within <= 2.0% of ground truth (NEVER double-time or half-time!)
        let bpm_err_pct = ((detected.estimated_bpm - true_bpm) / true_bpm).abs() * 100.0;
        assert!(
            bpm_err_pct <= 2.0,
            "[{name}] BPM error {bpm_err_pct:.2}% exceeds 2.0%: expected {true_bpm:.1} BPM, got {:.2} BPM (beats: {})",
            detected.estimated_bpm,
            detected.beat_times_ms.len()
        );

        // 2. Beat count matches musical pulse (no spurious 116-marker bursts on offbeats/vocals!)
        let expected_beat_count = true_beats_ms.len();
        assert!(
            detected.beat_times_ms.len().abs_diff(expected_beat_count) <= 2,
            "[{name}] Beat count {} drifted from expected {expected_beat_count} (BPM={:.2})",
            detected.beat_times_ms.len(),
            detected.estimated_bpm
        );

        // 3. Every detected beat aligns within <= 50ms (0.05s) of true on-beat grid!
        let mut max_beat_err_ms = 0.0_f64;
        for &beat_ms in &detected.beat_times_ms {
            let err = nearest_error_ms(beat_ms, &true_beats_ms);
            if err > max_beat_err_ms {
                max_beat_err_ms = err;
            }
            assert!(
                err <= 50.0,
                "[{name}] Beat at {beat_ms}ms drifted {err:.1}ms (> 50ms) from true beat grid"
            );
        }

        // 4. Downbeats (小節の頭 / Beat 1) accurately identified, spaced by 4 beats, within <= 50ms!
        assert_eq!(
            detected.beat_positions_in_bar.len(),
            detected.beat_times_ms.len()
        );
        assert_eq!(detected.bar_numbers.len(), detected.beat_times_ms.len());
        assert!(
            detected.downbeat_times_ms.len() >= 4,
            "[{name}] Expected at least 4 bar-head downbeats, got {}",
            detected.downbeat_times_ms.len()
        );

        // Downbeats must sit on true bar-head downbeats (within 50ms)
        let mut max_downbeat_err_ms = 0.0_f64;
        for &db_ms in &detected.downbeat_times_ms {
            let err = nearest_error_ms(db_ms, &true_downbeats_ms);
            if err > max_downbeat_err_ms {
                max_downbeat_err_ms = err;
            }
            assert!(
                err <= 50.0,
                "[{name}] Downbeat at {db_ms}ms drifted {err:.1}ms (> 50ms) from true downbeats (first 4 detected={:?}, truth={:?})",
                &detected.downbeat_times_ms[..detected.downbeat_times_ms.len().min(4)],
                &true_downbeats_ms[..true_downbeats_ms.len().min(4)]
            );
        }

        // Consecutive downbeats must be spaced by ~4 beats (1 bar)
        let expected_bar_ms = (60_000.0 / true_bpm) * 4.0;
        for pair in detected.downbeat_times_ms.windows(2) {
            let bar_gap = f64::from(pair[1].saturating_sub(pair[0]));
            assert!(
                (bar_gap - expected_bar_ms).abs() <= 80.0,
                "[{name}] Consecutive downbeats {:?} spaced by {bar_gap:.1}ms, expected ~{expected_bar_ms:.1}ms",
                pair
            );
        }

        println!(
            "PASS {name}: true={true_bpm:.1} BPM -> est={:.2} BPM (err={bpm_err_pct:.2}%), beats={} (max_err={max_beat_err_ms:.1}ms), downbeats={} (max_err={max_downbeat_err_ms:.1}ms)",
            detected.estimated_bpm,
            detected.beat_times_ms.len(),
            detected.downbeat_times_ms.len(),
        );
    }
}

#[test]
fn scenario_409_pickup_lead_in_and_timeline_marker_materialization_distinguishes_downbeats() {
    // 117 BPM song starting with 0.35s silence + 2 pickup beats before Bar 1 Beat 1
    let (pcm, true_beats_ms, true_downbeats_ms) = synthesize_vocal_band_track(117.0, 22.0, 0.35, 2);

    let repo = InMemoryTimelineRepository::default();
    let exporter = FfmpegVideoExporter;
    let renderer = RealTimelineFrameRenderer;
    let flows = TimelineFlows::new(&repo, &exporter, &renderer);
    flows
        .initialize_timeline("proj_409".to_string(), 1920, 1080, 30)
        .expect("init timeline");

    let detector = InMemoryPcmBeatDetector {
        samples: pcm,
        sample_rate: SAMPLE_RATE,
    };
    let (seq, detected) = flows
        .detect_audio_beats_to_markers(
            "proj_409",
            "vocal_pickup_117bpm.wav",
            &BeatDetectionOptions::default(),
            &detector,
        )
        .expect("flow beat detection succeeds");

    let bpm_err_pct = ((detected.estimated_bpm - 117.0) / 117.0).abs() * 100.0;
    assert!(
        bpm_err_pct <= 2.0,
        "Expected ~117 BPM with pickup lead-in, got {:.2} BPM",
        detected.estimated_bpm
    );

    // Every beat within 50ms of true beat grid
    for &beat_ms in &detected.beat_times_ms {
        let err = nearest_error_ms(beat_ms, &true_beats_ms);
        assert!(
            err <= 50.0,
            "Pickup track beat at {beat_ms}ms drifted {err:.1}ms from true grid"
        );
    }

    // Downbeat phase must lock onto Bar 1 Beat 1 (skipping the 2 pickup beats!)
    for &db_ms in &detected.downbeat_times_ms {
        let err = nearest_error_ms(db_ms, &true_downbeats_ms);
        assert!(
            err <= 50.0,
            "Pickup track downbeat at {db_ms}ms drifted {err:.1}ms from true bar heads (detected={:?}, truth={:?})",
            &detected.downbeat_times_ms[..detected.downbeat_times_ms.len().min(4)],
            &true_downbeats_ms[..true_downbeats_ms.len().min(4)]
        );
    }

    // Materialized TimelineMarkers must visually and semantically distinguish downbeats from regular beats
    let beat_markers: Vec<&TimelineMarker> = seq
        .markers
        .iter()
        .filter(|m| m.kind == TimelineMarkerKind::Beat)
        .collect();
    assert_eq!(beat_markers.len(), detected.beat_times_ms.len());

    let downbeat_markers: Vec<&&TimelineMarker> =
        beat_markers.iter().filter(|m| m.is_downbeat()).collect();
    let regular_markers: Vec<&&TimelineMarker> =
        beat_markers.iter().filter(|m| !m.is_downbeat()).collect();
    assert_eq!(downbeat_markers.len(), detected.downbeat_times_ms.len());
    assert!(!regular_markers.is_empty());

    for m in &downbeat_markers {
        assert_eq!(m.beat_in_bar, Some(1));
        assert!(m.bar_number.unwrap_or(0) >= 1);
        assert_eq!(m.color_hex, DEFAULT_DOWNBEAT_COLOR_HEX);
        assert!(
            m.label.contains("1拍目"),
            "Downbeat marker label must identify bar head, got '{}'",
            m.label
        );
    }
    for m in &regular_markers {
        assert!(matches!(m.beat_in_bar, Some(2..=4)));
        assert_eq!(m.color_hex, DEFAULT_BEAT_COLOR_HEX);
        assert!(
            m.label.contains("拍目") && !m.label.contains("1拍目"),
            "Regular on-beat marker label must distinguish from beat 1, got '{}'",
            m.label
        );
    }

    // Backward-compatibility check: legacy .sht JSON without beat_in_bar / bar_number deserializes cleanly
    let legacy_json = r##"{
        "id": "legacy_beat_1",
        "time_ms": 500,
        "label": "Beat 1",
        "color_hex": "#38bdf8",
        "kind": "beat"
    }"##;
    let legacy: TimelineMarker =
        serde_json::from_str(legacy_json).expect("legacy TimelineMarker JSON must deserialize");
    assert_eq!(legacy.kind, TimelineMarkerKind::Beat);
    assert_eq!(legacy.beat_in_bar, None);
    assert_eq!(legacy.bar_number, None);
}
