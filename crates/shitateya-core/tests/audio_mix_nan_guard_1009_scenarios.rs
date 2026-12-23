//! 利用者シナリオ: 音声ミキシングの非有限値（NaN/±Inf）保護、
//! 正常入力時のビット一致維持、および不正音声パケット拒否（Issue #1009）。

use std::collections::HashMap;
use std::f64::consts::PI;
use std::sync::Arc;

use shitateya_core::features::timeline::domain::{
    db_to_linear_gain, decode_audio_chunk_binary, ducking_window_linear_gain,
    encode_audio_chunk_binary, mix_audio_window, stereo_pan_gains, AudioClipPlan, AudioMixPlan,
    AudioMixPreset, AudioTrackPlan, ClipAudioDspSpec, DecodedClipAudio, DuckingWindow,
    RenderedAudioChunk, TrackKind, AUDIO_SAMPLE_RATE,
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

fn build_plan(
    pan: f64,
    volume_db: f64,
    clip_gain_db: f64,
    ducking_windows: Vec<DuckingWindow>,
) -> AudioMixPlan {
    AudioMixPlan {
        project_id: "proj_1009".to_string(),
        revision: 1,
        mix_preset: AudioMixPreset::FullMix,
        total_duration_ms: 1_000,
        audible_track_ids: vec!["a_bgm".to_string()],
        tracks: vec![AudioTrackPlan {
            track_id: "a_bgm".to_string(),
            kind: TrackKind::AudioBgm,
            volume_db,
            gain_db: 0.0,
            pan,
            clips: vec![AudioClipPlan {
                clip_id: "c1".to_string(),
                clip_name: "narration".to_string(),
                source_path: "dummy.wav".to_string(),
                start_ms: 0,
                duration_ms: 100,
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

#[test]
fn scenario_1_non_finite_params_and_samples_stay_finite_with_valid_peaks() {
    let g_nan = db_to_linear_gain(f64::NAN);
    let g_neg_inf = db_to_linear_gain(f64::NEG_INFINITY);
    let g_pos_inf = db_to_linear_gain(f64::INFINITY);
    let (pan_nan_l, pan_nan_r) = stereo_pan_gains(f64::NAN);
    let (pan_inf_l, pan_inf_r) = stereo_pan_gains(f64::INFINITY);
    let (pan_ninf_l, pan_ninf_r) = stereo_pan_gains(f64::NEG_INFINITY);

    let duck_nan = DuckingWindow {
        rule_id: "r1".to_string(),
        trigger_track_id: "a_nar".to_string(),
        start_ms: 0,
        end_ms: 100,
        attenuation_db: f64::NAN,
        attack_ms: 10,
        release_ms: 10,
    };
    let duck_g = ducking_window_linear_gain(&duck_nan, 0.05);

    let mut samples = build_sine_clip(4_800, 0.4);
    samples[100 * 2] = f32::NAN;
    samples[100 * 2 + 1] = f32::INFINITY;
    samples[101 * 2] = f32::NEG_INFINITY;
    samples[101 * 2 + 1] = f32::NAN;

    let mut decoded = HashMap::new();
    decoded.insert(
        "c1".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(samples)),
    );

    let plan = build_plan(f64::NAN, f64::NAN, 0.0, vec![duck_nan]);
    let chunk = mix_audio_window(&plan, &decoded, 0, 4_800);
    let non_finite_count = chunk.samples.iter().filter(|s| !s.is_finite()).count();
    let track_peak_l = chunk.tracks[0].peak_left;
    let track_peak_r = chunk.tracks[0].peak_right;

    println!(
        "SCENARIO1 g_nan={g_nan} g_neg_inf={g_neg_inf} g_pos_inf={g_pos_inf} pan_nan=({pan_nan_l},{pan_nan_r}) pan_inf=({pan_inf_l},{pan_inf_r}) pan_ninf=({pan_ninf_l},{pan_ninf_r}) duck_g={duck_g} non_finite={non_finite_count} track_peaks=({track_peak_l:.4},{track_peak_r:.4}) master_peaks=({:.4},{:.4})",
        chunk.master_peak_left, chunk.master_peak_right
    );

    assert!(g_nan.is_finite() && (g_nan - 1.0).abs() < 1e-12);
    assert!(g_neg_inf.is_finite() && g_neg_inf == 0.0);
    assert!(g_pos_inf.is_finite());
    assert_eq!((pan_nan_l, pan_nan_r), (1.0, 1.0));
    assert!(pan_inf_l.is_finite() && pan_inf_r.is_finite());
    assert!(pan_ninf_l.is_finite() && pan_ninf_r.is_finite());
    assert!(duck_g.is_finite());
    assert_eq!(non_finite_count, 0);
    assert!(track_peak_l.is_finite() && track_peak_l > 0.2);
    assert!(track_peak_r.is_finite() && track_peak_r > 0.2);
    assert!(chunk.master_peak_left.is_finite() && chunk.master_peak_left > 0.2);
    assert!(chunk.master_peak_right.is_finite() && chunk.master_peak_right > 0.2);
}

#[test]
fn scenario_2_finite_stereo_mix_is_bit_identical() {
    let samples = build_sine_clip(4_800, 0.35);
    let mut decoded = HashMap::new();
    decoded.insert(
        "c1".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(samples)),
    );

    let duck = DuckingWindow {
        rule_id: "r1".to_string(),
        trigger_track_id: "a_nar".to_string(),
        start_ms: 20,
        end_ms: 60,
        attenuation_db: -12.0,
        attack_ms: 10,
        release_ms: 10,
    };
    let plan = build_plan(-0.3, -1.5, 2.0, vec![duck]);
    let chunk = mix_audio_window(&plan, &decoded, 0, 4_800);
    let hash = fnv1a_f32_bits(&chunk.samples);
    let non_finite_count = chunk.samples.iter().filter(|s| !s.is_finite()).count();

    println!(
        "SCENARIO2 non_finite={non_finite_count} master_peaks=({:.6},{:.6}) fnv1a=0x{hash:016x}",
        chunk.master_peak_left, chunk.master_peak_right
    );

    assert_eq!(non_finite_count, 0);
    assert!(chunk.master_peak_left > 0.2 && chunk.master_peak_right > 0.1);
    // 変更前（origin/main）の同一入力に対する出力ビットハッシュと完全一致を確認
    assert_eq!(
        hash, 0x3838_5a2f_787b_4705,
        "正常な有限値ステレオ音声の合成結果が変更前と一致していません"
    );
}

#[test]
fn scenario_3_zero_channel_audio_chunk_packet_is_rejected() {
    let bad_chunk = RenderedAudioChunk {
        project_id: "proj_1009".to_string(),
        revision: 1,
        mix_preset: AudioMixPreset::FullMix,
        sample_rate: AUDIO_SAMPLE_RATE,
        channels: 0,
        start_frame: 0,
        frame_count: 4,
        total_frames: 4,
        has_audio_output: false,
        samples: Vec::new(),
        master_peak_left: 0.0,
        master_peak_right: 0.0,
        master_clipping: false,
        tracks: Vec::new(),
    };
    let bad_bytes = encode_audio_chunk_binary(&bad_chunk);
    let decoded_bad = decode_audio_chunk_binary(&bad_bytes);

    let good_chunk = RenderedAudioChunk {
        project_id: "proj_1009".to_string(),
        revision: 1,
        mix_preset: AudioMixPreset::FullMix,
        sample_rate: AUDIO_SAMPLE_RATE,
        channels: 2,
        start_frame: 0,
        frame_count: 2,
        total_frames: 2,
        has_audio_output: true,
        samples: vec![0.25, -0.25, 0.5, -0.5],
        master_peak_left: 0.5,
        master_peak_right: 0.5,
        master_clipping: false,
        tracks: Vec::new(),
    };
    let good_bytes = encode_audio_chunk_binary(&good_chunk);
    let decoded_good = decode_audio_chunk_binary(&good_bytes);

    println!(
        "SCENARIO3 bad_decoded_is_none={} good_decoded_is_some={}",
        decoded_bad.is_none(),
        decoded_good.is_some()
    );

    assert!(
        decoded_bad.is_none(),
        "チャンネル数0の音声パケットが復号を通過してはいけません"
    );
    assert!(decoded_good.is_some());
}
