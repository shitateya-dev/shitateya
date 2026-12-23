//! 利用者シナリオ: 音声クロスフェード自動補完のサンプル単位開始位置一致（Issue #679）
//!
//! 正本: `docs/system/scenarios/audio-xfade-sample-override-679.md`
//! 検証項目:
//! 1. `start_ms` 上は非重複でも、実際の再生開始位置 `start_sample_override` 上で重なり合う
//!    同一トラックの 2 つの音声クリップに対し、片側クロスフェード指定から反対側の
//!    等電力クロスフェードが自動補完され、継ぎ目の音量段差（ピーク飛び）が解消されること。
//! 2. 逆向き指定（右クリップの `crossfade_in_ms` のみ指定）でも左クリップ末尾へ
//!    等電力フェードアウトが自動補完され、確認再生のウィンドウ分割取得と一括書き出しの
//!    PCM がビット完全一致すること。
//! 3. `start_sample_override = None` の従来ミリ秒基準配置および非重複クリップの挙動が
//!    変わらないこと。

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use shitateya_core::features::timeline::domain::{
    mix_audio_window, ms_to_frames, AudioClipPlan, AudioMixPlan, AudioMixPreset, AudioTrackPlan,
    ClipAudioDspSpec, DecodedClipAudio, TrackKind, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE,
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

fn make_plan(clips: Vec<AudioClipPlan>, total_duration_ms: u32) -> AudioMixPlan {
    AudioMixPlan {
        project_id: "proj_679".to_string(),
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

fn make_audio_clip_plan(
    id: &str,
    start_ms: u32,
    duration_ms: u32,
    start_sample_override: Option<u64>,
    xfade_in_ms: u32,
    xfade_out_ms: u32,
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
        audio_dsp: ClipAudioDspSpec {
            crossfade_in_ms: xfade_in_ms,
            crossfade_out_ms: xfade_out_ms,
            ..Default::default()
        },
        optional_audio_stream: false,
        start_sample_override,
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

fn peak_in_frame_range(samples: &[f32], start_frame: usize, end_frame: usize) -> f32 {
    let mut peak = 0.0_f32;
    for frame in start_frame..end_frame {
        let l = samples[frame * AUDIO_CHANNELS].abs();
        let r = samples[frame * AUDIO_CHANNELS + 1].abs();
        peak = peak.max(l).max(r);
    }
    peak
}

#[test]
fn issue_679_crossfade_auto_pairs_using_start_sample_override() {
    // Left clip: 0ms..500ms (0..24000 samples), crossfade_out_ms=200.
    // Right clip: nominal start_ms=520ms (non-overlapping in ms!),
    //             BUT actual start_sample_override=350ms (16800 samples) -> 150ms real overlap!
    let left_clip = make_audio_clip_plan("left", 0, 500, Some(0), 0, 200);
    let right_clip = make_audio_clip_plan("right", 520, 500, Some(ms_to_frames(350)), 0, 0);

    let plan = make_plan(vec![left_clip, right_clip], 1_000);
    let mut decoded = HashMap::new();
    // Same-phase 220Hz sine @ 0.5 amplitude: if un-paired at right start (350ms), peak spikes
    // near (sin_left + 1.0) * 0.5 (~0.92+) vs smooth equal-power transition (~0.60 peak max).
    decoded.insert("left".to_string(), make_sine_clip(500, 220.0, 0.5));
    decoded.insert("right".to_string(), make_sine_clip(500, 220.0, 0.5));

    let total_frames = ms_to_frames(1_000) as usize;
    let full = mix_audio_window(&plan, &decoded, 0, total_frames);

    // Measure peak & max adjacent-sample jump across seam (350ms).
    let ov_start = ms_to_frames(350) as usize;
    let ov_10ms = ms_to_frames(360) as usize;
    let ov_end = ms_to_frames(500) as usize;
    let early_peak = peak_in_frame_range(&full.samples, ov_start, ov_10ms);
    let overlap_peak = peak_in_frame_range(&full.samples, ov_start, ov_end);
    let mut max_step_delta = 0.0_f32;
    for f in (ov_start.saturating_sub(24))..(ov_start + 24) {
        let dl = (full.samples[f * AUDIO_CHANNELS] - full.samples[(f - 1) * AUDIO_CHANNELS]).abs();
        let dr = (full.samples[f * AUDIO_CHANNELS + 1]
            - full.samples[(f - 1) * AUDIO_CHANNELS + 1])
            .abs();
        max_step_delta = max_step_delta.max(dl).max(dr);
    }

    if let Ok(dump_path) = std::env::var("SHITATEYA_DUMP_679_PCM") {
        write_f32le_pcm(&PathBuf::from(dump_path), &full.samples);
    }
    println!(
        "FORWARD_EARLY_10MS_PEAK={early_peak:.4} OVERLAP_PEAK={overlap_peak:.4} MAX_STEP_DELTA={max_step_delta:.4} MASTER_CLIPPING={}",
        full.master_clipping
    );

    // With paired equal-power fade-in on right (clamped to overlap_frames = 150ms = 7200 samples),
    // right gain over 0..10ms is <= sin(pi/2 * 10/150) ≈ 0.105, so early_peak stays smooth and
    // adjacent sample delta stays close to continuous 220Hz slope (~0.015) with zero click jump!
    assert!(
        early_peak < 0.62,
        "expected smooth auto-paired fade-in on right clip start, got early_peak={early_peak:.4}"
    );
    assert!(
        overlap_peak < 0.78,
        "expected constant-power crossfade peak control, got overlap_peak={overlap_peak:.4}"
    );
    assert!(
        max_step_delta < 0.05,
        "expected click-free seam step delta, got max_step_delta={max_step_delta:.4}"
    );
}

#[test]
fn issue_679_reverse_crossfade_negative_guard_and_chunked_parity() {
    // Reverse direction: only right clip specifies crossfade_in_ms=200.
    // Left clip nominal end=500ms, right nominal start_ms=520ms (non-overlapping in ms),
    // actual start_sample_override=350ms (150ms overlap).
    let left_clip = make_audio_clip_plan("left", 0, 500, Some(0), 0, 0);
    let right_clip = make_audio_clip_plan("right", 520, 500, Some(ms_to_frames(350)), 200, 0);

    let plan = make_plan(vec![left_clip, right_clip], 1_000);
    let mut decoded = HashMap::new();
    decoded.insert("left".to_string(), make_sine_clip(500, 220.0, 0.5));
    decoded.insert("right".to_string(), make_sine_clip(500, 220.0, 0.5));

    let total_frames = ms_to_frames(1_000) as usize;
    let full = mix_audio_window(&plan, &decoded, 0, total_frames);

    // Last 10ms of overlap (490ms..500ms): left clip must have auto-paired equal-power fade-out!
    let tail_start = ms_to_frames(490) as usize;
    let ov_end = ms_to_frames(500) as usize;
    let tail_peak = peak_in_frame_range(&full.samples, tail_start, ov_end);
    println!("REVERSE_TAIL_10MS_PEAK={tail_peak:.4}");
    assert!(
        tail_peak < 0.62,
        "expected smooth auto-paired fade-out on left clip tail, got tail_peak={tail_peak:.4}"
    );

    // Windowed preview chunks (2048 frames each) must be bit-identical to full export PCM.
    let mut chunked_samples = Vec::with_capacity(full.samples.len());
    let mut cursor = 0usize;
    while cursor < total_frames {
        let len = (total_frames - cursor).min(2_048);
        let chunk = mix_audio_window(&plan, &decoded, cursor as u64, len);
        chunked_samples.extend_from_slice(&chunk.samples);
        cursor += len;
    }
    assert_eq!(
        full.samples, chunked_samples,
        "chunked preview PCM must match full export PCM bit-for-bit"
    );

    // Negative guard 1: start_ms LOOKS overlapping (350ms < 500ms), BUT actual start_sample_override
    // is NON-overlapping (550ms > 500ms) -> right clip MUST NOT receive unwanted auto-paired fade-in!
    let false_overlap_plan = make_plan(
        vec![
            make_audio_clip_plan("left", 0, 500, Some(0), 0, 200),
            make_audio_clip_plan("right", 350, 400, Some(ms_to_frames(550)), 0, 0),
        ],
        1_000,
    );
    let false_ov = mix_audio_window(&false_overlap_plan, &decoded, 0, total_frames);
    let false_ov_right_early_peak = peak_in_frame_range(
        &false_ov.samples,
        ms_to_frames(550) as usize,
        ms_to_frames(560) as usize,
    );
    println!("NEGATIVE_FALSE_OVERLAP_RIGHT_EARLY_PEAK={false_ov_right_early_peak:.4}");
    assert!(
        false_ov_right_early_peak > 0.48,
        "clip non-overlapping by start_sample_override must NOT receive auto-paired fade-in: {false_ov_right_early_peak:.4}"
    );

    // Negative guard 2: Non-overlapping legacy ms-only baseline must remain untouched (0.5 peak).
    let legacy_plan = make_plan(
        vec![
            make_audio_clip_plan("left", 0, 400, None, 0, 200),
            make_audio_clip_plan("right", 500, 400, None, 0, 0),
        ],
        1_000,
    );
    let legacy = mix_audio_window(&legacy_plan, &decoded, 0, total_frames);
    let right_early_peak = peak_in_frame_range(
        &legacy.samples,
        ms_to_frames(500) as usize,
        ms_to_frames(510) as usize,
    );
    assert!(
        right_early_peak > 0.48,
        "non-overlapping legacy clip must NOT receive auto-paired fade-in: {right_early_peak:.4}"
    );
}
