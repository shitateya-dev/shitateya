//! 利用者シナリオ: 確認再生と動画書き出しにおける音声バランス・自動音量調整の整合保護（Issue #1116）。
//!
//! 既マージ済みの書き出し計画の非有限値保護ルールに確認再生の音声ミキシングを揃え、
//! 左右バランスの正負無限大、ダッキング減衰量の非有限・極端値、320区間重複オーバーフロー、
//! 既存の汎用デシベル変換契約、および通常の有限ステレオミックスのビット完全一致を検証する。

use std::collections::HashMap;
use std::f64::consts::PI;
use std::sync::Arc;

use shitateya_core::features::timeline::domain::{
    db_to_linear_gain, ducking_window_linear_gain, mix_audio_window, stereo_pan_gains,
    AudioClipPlan, AudioMixPlan, AudioMixPreset, AudioTrackPlan, ClipAudioDspSpec,
    ClipColorAdjustment, ClipTransform, DecodedClipAudio, DuckingRule, DuckingWindow, TimelineClip,
    TimelineRenderPlan, TimelineSequence, TrackKind, VideoExportSpec, AUDIO_SAMPLE_RATE,
};

fn fnv1a_f32_bits(samples: &[f32]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &s in samples {
        for b in s.to_bits().to_le_bytes() {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    }
    hash
}

fn sample_clip(id: &str, path: &str, start_ms: u32, duration_ms: u32) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: id.to_string(),
        source_path: path.to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn sample_export_spec() -> VideoExportSpec {
    VideoExportSpec {
        output_path: "out.mp4".to_string(),
        width: 320,
        height: 180,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn sequence_for_parity(pan: f64, ducking_db: f64) -> TimelineSequence {
    let mut seq = TimelineSequence::default_studio_layout("proj-1116".to_string(), 320, 180, 24);
    seq.tracks
        .iter_mut()
        .find(|t| t.id == "v1")
        .unwrap()
        .clips
        .push(sample_clip("vclip", "clip.png", 0, 2_000));

    let bgm = seq.tracks.iter_mut().find(|t| t.id == "a_bgm").unwrap();
    bgm.pan = pan;
    bgm.clips.push(sample_clip("aclip", "bgm.wav", 0, 2_000));

    let voice = seq.tracks.iter_mut().find(|t| t.id == "a_ambient").unwrap();
    voice
        .clips
        .push(sample_clip("v_a", "voice.wav", 500, 1_000));

    seq.ducking_rules.push(DuckingRule {
        id: "duck1".to_string(),
        trigger_track_id: "a_ambient".to_string(),
        target_track_id: "a_bgm".to_string(),
        attenuation_db: ducking_db,
        attack_ms: 100,
        release_ms: 200,
        enabled: true,
    });
    seq
}

fn build_sine_clip(frames: usize, amp: f64) -> Vec<f32> {
    let mut out = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / f64::from(AUDIO_SAMPLE_RATE);
        let v = (amp * (2.0 * PI * 440.0 * t).sin()) as f32;
        out.push(v);
        out.push(v);
    }
    out
}

fn build_mix_plan(
    pan: f64,
    volume_db: f64,
    gain_db: f64,
    clip_gain_db: f64,
    duration_ms: u32,
    ducking_windows: Vec<DuckingWindow>,
) -> AudioMixPlan {
    AudioMixPlan {
        project_id: "proj_1116".to_string(),
        revision: 1,
        mix_preset: AudioMixPreset::FullMix,
        total_duration_ms: duration_ms,
        audible_track_ids: vec!["a_bgm".to_string()],
        tracks: vec![AudioTrackPlan {
            track_id: "a_bgm".to_string(),
            kind: TrackKind::AudioBgm,
            volume_db,
            gain_db,
            pan,
            clips: vec![AudioClipPlan {
                clip_id: "c1".to_string(),
                clip_name: "bgm".to_string(),
                source_path: "dummy.wav".to_string(),
                start_ms: 0,
                duration_ms,
                source_in_ms: 0,
                speed: 1.0,
                speed_ramp: None,
                effective_base_db: 0.0,
                clip_gain_db,
                fade_in_ms: 0,
                fade_out_ms: 0,
                audio_dsp: ClipAudioDspSpec::default(),
                optional_audio_stream: false,
                start_sample_override: None,
            }],
            ducking_windows,
            voice_cleanup: None,
        }],
        master_voice_cleanup: None,
        has_audio_output: true,
    }
}

#[test]
fn scenario_1_stereo_pan_parity_between_preview_and_export() {
    let spec = sample_export_spec();
    let non_finite_cases = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
    let normal_cases = [-1.0_f64, -0.3, 0.0, 0.5, 1.0];

    let mut checked = 0usize;
    let mut failed = 0usize;

    for pan in non_finite_cases {
        checked += 1;
        let (l, r) = stereo_pan_gains(pan);
        let plan = TimelineRenderPlan::from_sequence(&sequence_for_parity(pan, -12.0), &spec)
            .expect("export plan builds");
        // render_plan.rs omits pan=stereo when finite_or(pan, 0.0).abs() <= 1e-4 (implicit center 1.0, 1.0).
        let export_omits_pan = !plan.filter_complex.contains("pan=stereo");
        if (l, r) != (1.0, 1.0) || !export_omits_pan {
            failed += 1;
            eprintln!(
                "PAN_MISMATCH pan={pan} preview=({l},{r}) export_omits_pan={export_omits_pan}"
            );
        }
    }

    for pan in normal_cases {
        checked += 1;
        let (l, r) = stereo_pan_gains(pan);
        let plan = TimelineRenderPlan::from_sequence(&sequence_for_parity(pan, -12.0), &spec)
            .expect("export plan builds");
        if pan.abs() <= 1e-4 {
            if (l, r) != (1.0, 1.0) || plan.filter_complex.contains("pan=stereo") {
                failed += 1;
                eprintln!("PAN_MISMATCH pan={pan} preview=({l},{r})");
            }
        } else {
            let expected_filter = format!("pan=stereo|c0={l:.4}*c0|c1={r:.4}*c1");
            if !plan.filter_complex.contains(&expected_filter) {
                failed += 1;
                eprintln!("PAN_MISMATCH pan={pan} preview=({l},{r}) missing={expected_filter}");
            }
        }
    }

    eprintln!("ISSUE_1116_METRICS pan_parity: {failed}/{checked}");
    assert_eq!(failed, 0, "stereo pan preview/export mismatches detected");
}

#[test]
fn scenario_2_ducking_gain_parity_and_generic_db_contract() {
    let spec = sample_export_spec();
    // attack=100ms (0.400..0.500), hold=0.500..1.500, release=200ms (1.500..1.700)
    let sample_times = [0.2_f64, 0.45, 1.0, 1.6, 1.9];
    let cases = [
        (f64::NAN, 1.0_f64, "1.0000"),
        (f64::INFINITY, 1.0_f64, "1.0000"),
        (f64::NEG_INFINITY, 1.0_f64, "1.0000"),
        (1e4, 10.0_f64, "10.0000"),
        (-1e4, 1e-12_f64, "0.0000"),
    ];

    let mut checked = 0usize;
    let mut failed = 0usize;

    for (att_db, expected_hold, expected_export_token) in cases {
        let plan = TimelineRenderPlan::from_sequence(&sequence_for_parity(0.0, att_db), &spec)
            .expect("export plan builds");
        let export_token = format!("between(t,0.500,1.500),{expected_export_token},");
        let export_matches = plan.filter_complex.contains(&export_token);

        let window = DuckingWindow {
            rule_id: "duck1".to_string(),
            trigger_track_id: "a_ambient".to_string(),
            start_ms: 500,
            end_ms: 1_500,
            attenuation_db: att_db,
            attack_ms: 100,
            release_ms: 200,
        };

        let expected_gains = [
            1.0,
            1.0 - (1.0 - expected_hold) * 0.5,
            expected_hold,
            expected_hold + (1.0 - expected_hold) * 0.5,
            1.0,
        ];

        for (&t_sec, &expected) in sample_times.iter().zip(expected_gains.iter()) {
            checked += 1;
            let got = ducking_window_linear_gain(&window, t_sec);
            let ok_preview = got.is_finite() && (got - expected).abs() <= 1e-12;
            if !ok_preview || !export_matches {
                failed += 1;
                eprintln!(
                    "DUCK_MISMATCH att_db={att_db} t={t_sec} got={got} expected={expected} export_matches={export_matches}"
                );
            }
        }
    }

    // Existing generic db_to_linear_gain contract must remain unchanged.
    let neg_inf_generic = db_to_linear_gain(f64::NEG_INFINITY);
    checked += 1;
    if neg_inf_generic != 0.0 {
        failed += 1;
        eprintln!("DB_GENERIC_CHANGED got={neg_inf_generic} expected=0.0");
    }

    eprintln!("ISSUE_1116_METRICS ducking_parity: {failed}/{checked}");
    assert_eq!(failed, 0, "ducking preview/export mismatches detected");
}

#[test]
fn scenario_3_overlapping_ducking_overflow_stays_finite_and_audible() {
    let windows: Vec<DuckingWindow> = (0..320)
        .map(|i| DuckingWindow {
            rule_id: format!("duck_{i}"),
            trigger_track_id: "a_nar".to_string(),
            start_ms: 0,
            end_ms: 100,
            attenuation_db: 20.0,
            attack_ms: 10,
            release_ms: 10,
        })
        .collect();

    let frames = 480usize; // 10ms at 48kHz
    let samples = build_sine_clip(frames, 1e-12);
    let mut decoded = HashMap::new();
    decoded.insert(
        "c1".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(samples)),
    );

    let plan = build_mix_plan(0.0, 0.0, 0.0, 0.0, 100, windows);
    let chunk = mix_audio_window(&plan, &decoded, 0, frames);
    let non_finite = chunk.samples.iter().filter(|s| !s.is_finite()).count();
    let track = &chunk.tracks[0];
    let peaks_finite = track.peak_left.is_finite()
        && track.peak_right.is_finite()
        && track.max_ducking_attenuation_db.is_finite()
        && chunk.master_peak_left.is_finite()
        && chunk.master_peak_right.is_finite();
    let audible = chunk.master_peak_left > 0.0 && chunk.master_peak_right > 0.0;

    eprintln!(
        "ISSUE_1116_METRICS overflow_320: non_finite={non_finite} peaks_finite={peaks_finite} audible={audible} master_peaks=({:.6},{:.6}) max_duck_db={:.4}",
        chunk.master_peak_left, chunk.master_peak_right, track.max_ducking_attenuation_db
    );

    assert_eq!(non_finite, 0, "mixed samples must remain finite");
    assert!(
        peaks_finite,
        "peak telemetry and max ducking dB must remain finite"
    );
    assert!(
        audible,
        "ducking overflow must not collapse signal to silence"
    );
}

#[test]
fn scenario_4_normal_finite_stereo_mix_baseline_is_bit_identical() {
    let frames = 4_800usize;
    let samples = build_sine_clip(frames, 0.35);
    let mut decoded = HashMap::new();
    decoded.insert(
        "c1".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(samples)),
    );

    let ducking = vec![
        DuckingWindow {
            rule_id: "r1".to_string(),
            trigger_track_id: "a_nar".to_string(),
            start_ms: 20,
            end_ms: 60,
            attenuation_db: -12.0,
            attack_ms: 10,
            release_ms: 10,
        },
        DuckingWindow {
            rule_id: "r2".to_string(),
            trigger_track_id: "a_nar2".to_string(),
            start_ms: 40,
            end_ms: 80,
            attenuation_db: -6.0,
            attack_ms: 15,
            release_ms: 15,
        },
    ];
    let plan = build_mix_plan(-0.35, -3.0, 1.5, 2.0, 100, ducking);
    let chunk = mix_audio_window(&plan, &decoded, 0, frames);
    let hash = fnv1a_f32_bits(&chunk.samples);
    let non_finite = chunk.samples.iter().filter(|s| !s.is_finite()).count();

    eprintln!(
        "ISSUE_1116_BASELINE_HASH=0x{hash:016x} non_finite={non_finite} master_peaks=({:.6},{:.6})",
        chunk.master_peak_left, chunk.master_peak_right
    );

    assert_eq!(non_finite, 0);
    assert!(chunk.master_peak_left > 0.1 && chunk.master_peak_right > 0.05);
    // 変更前（origin/main）の同一入力に対する出力ビットハッシュと完全一致を確認
    assert_eq!(
        hash, 0xef63_9670_2d33_6d57,
        "正常な有限値ステレオ音声の合成結果が変更前と一致していません"
    );
}
