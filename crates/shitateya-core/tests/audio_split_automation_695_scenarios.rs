//! 利用者シナリオ: 音声クリップ分割時の音量・左右バランス制御点補間引き継ぎ（Issue #695）
//!
//! 正本: `docs/system/scenarios/audio-split-automation-695.md`
//! 検証項目:
//! 1. 音量制御点（0ms: 0dB -> 2000ms: -18dB, Linear / Smooth）付きクリップを 1000ms で分割すると、
//!    前半末尾（1000ms）と後半先頭（0ms）に補間値（-9dB）が自動挿入され、連結波形に急段差が起きないこと。
//! 2. 左右バランス制御点（0ms: -1.0 -> 2000ms: +1.0）付きクリップを 1000ms で分割すると、
//!    前半末尾・後半先頭に中央値（0.0）が補間挿入され、L/R 急反転が起きないこと。
//! 3. 制御点 0/1 件・分割点に既存制御点あり・範囲外分割・未ソート入力で重複挿入や異常が起きないこと。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use shitateya_core::features::timeline::domain::{
    evaluate_pan_keyframes, evaluate_volume_keyframes_db, mix_audio_window, ms_to_frames,
    AudioClipPlan, AudioMixPlan, AudioMixPreset, AudioPanKeyframe, AudioTrackPlan,
    AudioVolumeInterpolation, AudioVolumeKeyframe, ClipAudioDspSpec, DecodedClipAudio, TrackKind,
    AUDIO_CHANNELS, AUDIO_SAMPLE_RATE,
};

fn make_sine_clip(duration_ms: u32, freq_hz: f64, amplitude: f32) -> Arc<DecodedClipAudio> {
    let frames = ms_to_frames(duration_ms) as usize;
    let mut samples = Vec::with_capacity(frames * AUDIO_CHANNELS);
    for i in 0..frames {
        let t = i as f64 / f64::from(AUDIO_SAMPLE_RATE);
        let v = (2.0 * std::f64::consts::PI * freq_hz * t).sin() as f32 * amplitude;
        samples.push(v);
        samples.push(v);
    }
    Arc::new(DecodedClipAudio::from_interleaved(samples))
}

fn make_audio_clip_plan(
    id: &str,
    start_ms: u32,
    duration_ms: u32,
    dsp: ClipAudioDspSpec,
) -> AudioClipPlan {
    AudioClipPlan {
        clip_id: id.to_string(),
        clip_name: id.to_string(),
        source_path: format!("{id}.wav"),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        speed: 1.0,
        speed_ramp: None,
        effective_base_db: 0.0,
        clip_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        audio_dsp: dsp,
        optional_audio_stream: false,
        start_sample_override: None,
    }
}

fn make_plan(clips: Vec<AudioClipPlan>, total_duration_ms: u32) -> AudioMixPlan {
    AudioMixPlan {
        project_id: "proj_695".to_string(),
        revision: 1,
        mix_preset: AudioMixPreset::FullMix,
        total_duration_ms,
        audible_track_ids: vec!["a1".to_string()],
        tracks: vec![AudioTrackPlan {
            track_id: "a1".to_string(),
            kind: TrackKind::AudioBgm,
            volume_db: 0.0,
            gain_db: 0.0,
            pan: 0.0,
            clips,
            ducking_windows: Vec::new(),
            voice_cleanup: None,
        }],
        master_voice_cleanup: None,
        has_audio_output: true,
    }
}

fn write_f32le_pcm(path: &PathBuf, samples: &[f32]) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut bytes = Vec::with_capacity(samples.len() * 4);
    for &s in samples {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    fs::write(path, bytes).expect("write f32le pcm");
}

fn rms_in_range(samples: &[f32], start_frame: usize, end_frame: usize) -> f64 {
    let mut sum_sq = 0.0f64;
    let mut count = 0usize;
    for f in start_frame..end_frame {
        let l = f64::from(samples[f * AUDIO_CHANNELS]);
        let r = f64::from(samples[f * AUDIO_CHANNELS + 1]);
        sum_sq += l * l + r * r;
        count += 2;
    }
    (sum_sq / count.max(1) as f64).sqrt()
}

#[test]
fn issue_695_split_at_preserves_interpolated_volume_and_pan_ramps() {
    let dsp = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(0, 0.0),
            AudioVolumeKeyframe::linear(2_000, -18.0),
        ],
        pan_keyframes: vec![
            AudioPanKeyframe::linear(0, -1.0),
            AudioPanKeyframe::linear(2_000, 1.0),
        ],
        ..Default::default()
    };

    let (left, right) = dsp.split_at(1_000, 1_000);
    left.validate(1_000).expect("left split spec must validate");
    right
        .validate(1_000)
        .expect("right split spec must validate");
    assert_eq!(left.volume_keyframes.len(), 2);
    assert_eq!(right.volume_keyframes.len(), 2);
    assert_eq!(left.pan_keyframes.len(), 2);
    assert_eq!(right.pan_keyframes.len(), 2);

    // Render combined split clips vs original unsplit clip (volume ramp only for clear mono/stereo RMS check).
    let vol_only_dsp = ClipAudioDspSpec {
        volume_keyframes: dsp.volume_keyframes.clone(),
        ..Default::default()
    };
    let (v_left, v_right) = vol_only_dsp.split_at(1_000, 1_000);
    let split_plan = make_plan(
        vec![
            make_audio_clip_plan("left", 0, 1_000, v_left),
            make_audio_clip_plan("right", 1_000, 1_000, v_right),
        ],
        2_000,
    );
    let mut decoded = HashMap::new();
    decoded.insert("left".to_string(), make_sine_clip(1_000, 220.0, 0.8));
    decoded.insert("right".to_string(), make_sine_clip(1_000, 220.0, 0.8));
    let total_frames = ms_to_frames(2_000) as usize;
    let mixed = mix_audio_window(&split_plan, &decoded, 0, total_frames);

    if let Ok(dump_path) = std::env::var("SHITATEYA_DUMP_695_PCM") {
        write_f32le_pcm(&PathBuf::from(dump_path), &mixed.samples);
    }

    // Compare 20ms just before split (980..1000ms) vs 20ms just after split (1000..1020ms).
    let before_rms = rms_in_range(
        &mixed.samples,
        ms_to_frames(980) as usize,
        ms_to_frames(1_000) as usize,
    );
    let after_rms = rms_in_range(
        &mixed.samples,
        ms_to_frames(1_000) as usize,
        ms_to_frames(1_020) as usize,
    );
    let ratio = (before_rms / after_rms.max(1e-9)).max(after_rms / before_rms.max(1e-9));
    println!("VOLUME_SPLIT_BEFORE_RMS={before_rms:.4} AFTER_RMS={after_rms:.4} RATIO={ratio:.3}");
    assert!(
        ratio < 1.08,
        "volume cliff at split point! before_rms={before_rms:.4}, after_rms={after_rms:.4}, ratio={ratio:.3}"
    );

    // Exact keyframe boundary values for BOTH volume & pan.
    let left_end_db = evaluate_volume_keyframes_db(&left.volume_keyframes, 1.0);
    let right_start_db = evaluate_volume_keyframes_db(&right.volume_keyframes, 0.0);
    assert!(
        (left_end_db - (-9.0)).abs() < 1e-6 && (right_start_db - (-9.0)).abs() < 1e-6,
        "volume boundary mismatch: left_end={left_end_db}, right_start={right_start_db}"
    );

    let left_end_pan = evaluate_pan_keyframes(&left.pan_keyframes, 1.0);
    let right_start_pan = evaluate_pan_keyframes(&right.pan_keyframes, 0.0);
    assert!(
        left_end_pan.abs() < 1e-5 && right_start_pan.abs() < 1e-5,
        "pan boundary mismatch: left_end={left_end_pan}, right_start={right_start_pan}"
    );
}

#[test]
fn issue_695_split_at_smooth_curve_unsorted_and_negative_guards() {
    // Smooth volume ramp evaluated at 500ms (raw_u=0.25 -> smoothstep=0.15625 -> -3.125dB).
    let smooth_dsp = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe {
                time_ms: 2_000,
                gain_db: -20.0,
                interpolation: AudioVolumeInterpolation::Linear,
            },
            AudioVolumeKeyframe {
                time_ms: 0,
                gain_db: 0.0,
                interpolation: AudioVolumeInterpolation::Smooth,
            },
        ],
        pan_keyframes: vec![
            AudioPanKeyframe::smooth(2_000, 1.0),
            AudioPanKeyframe::smooth(0, -1.0),
        ],
        ..Default::default()
    };
    let (sl, sr) = smooth_dsp.split_at(500, 1_500);
    sl.validate(500).expect("smooth left must validate");
    sr.validate(1_500).expect("smooth right must validate");
    let expected_db = -20.0 * (0.25_f64 * 0.25 * (3.0 - 2.0 * 0.25));
    let expected_pan = -1.0 + 2.0 * (0.25_f64 * 0.25 * (3.0 - 2.0 * 0.25));
    assert!((evaluate_volume_keyframes_db(&sl.volume_keyframes, 0.5) - expected_db).abs() < 1e-4);
    assert!((evaluate_volume_keyframes_db(&sr.volume_keyframes, 0.0) - expected_db).abs() < 1e-4);
    assert!((evaluate_pan_keyframes(&sl.pan_keyframes, 0.5) - expected_pan).abs() < 1e-4);
    assert!((evaluate_pan_keyframes(&sr.pan_keyframes, 0.0) - expected_pan).abs() < 1e-4);

    // Negative guards: 0 keyframes, 1 keyframe, exact keyframe at split, outside range -> no duplicates.
    let empty = ClipAudioDspSpec::default();
    let (el, er) = empty.split_at(500, 500);
    assert!(el.volume_keyframes.is_empty() && er.volume_keyframes.is_empty());
    assert!(el.pan_keyframes.is_empty() && er.pan_keyframes.is_empty());

    let single = ClipAudioDspSpec {
        volume_keyframes: vec![AudioVolumeKeyframe::linear(200, -6.0)],
        pan_keyframes: vec![AudioPanKeyframe::linear(200, 0.5)],
        ..Default::default()
    };
    let (gl, gr) = single.split_at(500, 500);
    assert_eq!(gl.volume_keyframes.len(), 1);
    assert!(gr.volume_keyframes.is_empty());
    assert_eq!(gl.pan_keyframes.len(), 1);
    assert!(gr.pan_keyframes.is_empty());

    let exact_hit = ClipAudioDspSpec {
        volume_keyframes: vec![
            AudioVolumeKeyframe::linear(0, 0.0),
            AudioVolumeKeyframe::linear(1_000, -9.0),
            AudioVolumeKeyframe::linear(2_000, -18.0),
        ],
        pan_keyframes: vec![
            AudioPanKeyframe::linear(0, -1.0),
            AudioPanKeyframe::linear(1_000, 0.0),
            AudioPanKeyframe::linear(2_000, 1.0),
        ],
        ..Default::default()
    };
    let (xl, xr) = exact_hit.split_at(1_000, 1_000);
    assert_eq!(xl.volume_keyframes.len(), 2);
    assert_eq!(xr.volume_keyframes.len(), 2);
    assert_eq!(xl.pan_keyframes.len(), 2);
    assert_eq!(xr.pan_keyframes.len(), 2);
}
