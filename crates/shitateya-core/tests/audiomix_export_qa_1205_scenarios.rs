//! 利用者シナリオ: 音声ミックス計算・書き出しエンコード・音量検証の極端値／不正設定防御（Issue #1205）。
//!
//! 負のゼロ（-0.0）正規化、逆転ダッキング区間、ゼロ長・空窓重複判定、u64::MAX 境界加算、
//! ステートフル DSP・マスター音声クリーンアップ前後の非有限値防御、SHAU パケット検証、
//! プリセットキー文字列衛生、resolve() 直呼び境界防御、および AppliedLoudness の
//! 非有限目標値・差分オーバーフロー・-0.0 防御を検証する。

use std::collections::HashMap;
use std::f64::consts::PI;
use std::sync::Arc;

use shitateya_core::features::timeline::domain::{
    decode_audio_chunk_binary, ducking_window_linear_gain, encode_audio_chunk_binary,
    mix_audio_window, AppliedLoudness, AudioClipPlan, AudioEchoSpec, AudioEqSpec, AudioMixPlan,
    AudioMixPreset, AudioTrackPlan, ClipAudioDspSpec, DecodedClipAudio, DuckingWindow,
    EncoderSpeed, ExportQuality, FrameRateMode, LoudnessMeasurement, LoudnessPreset,
    LoudnessTarget, OutputLoudness, RationalFps, RenderedAudioChunk, TimelineError, TrackKind,
    VideoEncodingSettings, VideoRateControl, VoiceCleanupSpec, AUDIO_SAMPLE_RATE,
};

const MAX_CRF: u8 = 51;
const MIN_VIDEO_BITRATE_KBPS: u32 = 100;
const MAX_VIDEO_BITRATE_KBPS: u32 = 200_000;
const SOCIAL_LOUDNESS_LUFS: f64 = -14.0;
const SOCIAL_TRUE_PEAK_DBTP: f64 = -1.0;

fn is_neg_zero_f32(v: f32) -> bool {
    v.to_bits() == (-0.0_f32).to_bits()
}

fn is_neg_zero_f64(v: f64) -> bool {
    v.to_bits() == (-0.0_f64).to_bits()
}

fn quantized_fnv1a_f32(samples: &[f32]) -> (u64, usize) {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut near_half = 0usize;
    for &s in samples {
        let scaled = f64::from(s) * 100_000.0;
        let frac = (scaled - scaled.floor()).abs();
        if (frac - 0.5).abs() < 1e-2 {
            near_half += 1;
        }
        let q = scaled.round() as i64;
        for b in q.to_le_bytes() {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    }
    (hash, near_half)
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

fn base_clip_plan(clip_id: &str, start_ms: u32, duration_ms: u32) -> AudioClipPlan {
    AudioClipPlan {
        clip_id: clip_id.to_string(),
        clip_name: clip_id.to_string(),
        source_path: "dummy.wav".to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        speed: 1.0,
        speed_ramp: None,
        effective_base_db: 0.0,
        clip_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        audio_dsp: ClipAudioDspSpec::default(),
        optional_audio_stream: false,
        start_sample_override: None,
    }
}

fn single_track_plan(
    clip: AudioClipPlan,
    pan: f64,
    volume_db: f64,
    ducking_windows: Vec<DuckingWindow>,
    master_voice_cleanup: Option<VoiceCleanupSpec>,
    total_duration_ms: u32,
) -> AudioMixPlan {
    AudioMixPlan {
        project_id: "proj_1205".to_string(),
        revision: 1,
        mix_preset: AudioMixPreset::FullMix,
        total_duration_ms,
        audible_track_ids: vec!["a_bgm".to_string()],
        tracks: vec![AudioTrackPlan {
            track_id: "a_bgm".to_string(),
            kind: TrackKind::AudioBgm,
            volume_db,
            gain_db: 0.0,
            pan,
            clips: vec![clip],
            ducking_windows,
            voice_cleanup: None,
        }],
        master_voice_cleanup,
        has_audio_output: true,
    }
}

fn sample_target() -> LoudnessTarget {
    LoudnessTarget {
        integrated_lufs: -14.0,
        true_peak_dbtp: -1.0,
        loudness_range_lu: 11.0,
    }
}

fn sample_before() -> LoudnessMeasurement {
    LoudnessMeasurement {
        integrated_lufs: -18.0,
        true_peak_dbtp: -2.0,
        loudness_range_lu: 6.0,
        threshold_lufs: -28.0,
        target_offset_lu: 0.0,
    }
}

fn check_no_neg_zero_target(t: LoudnessTarget, label: &str, failures: &mut Vec<String>) {
    if is_neg_zero_f64(t.integrated_lufs) {
        failures.push(format!("{label}: target.I=-0.0"));
    }
    if is_neg_zero_f64(t.true_peak_dbtp) {
        failures.push(format!("{label}: target.TP=-0.0"));
    }
    if is_neg_zero_f64(t.loudness_range_lu) {
        failures.push(format!("{label}: target.LRA=-0.0"));
    }
}

fn check_no_neg_zero_before(m: LoudnessMeasurement, label: &str, failures: &mut Vec<String>) {
    if is_neg_zero_f64(m.integrated_lufs) {
        failures.push(format!("{label}: before.I=-0.0"));
    }
    if is_neg_zero_f64(m.true_peak_dbtp) {
        failures.push(format!("{label}: before.TP=-0.0"));
    }
    if is_neg_zero_f64(m.loudness_range_lu) {
        failures.push(format!("{label}: before.LRA=-0.0"));
    }
    if is_neg_zero_f64(m.threshold_lufs) {
        failures.push(format!("{label}: before.thresh=-0.0"));
    }
    if is_neg_zero_f64(m.target_offset_lu) {
        failures.push(format!("{label}: before.offset=-0.0"));
    }
}

#[test]
fn scenario_1_audio_mix_neg_zero_inverted_duck_empty_overlap_u64_max_and_shau() {
    let mut failures = Vec::new();

    // 1-a. プレーン経路での -0.0 / NaN / ±Inf サンプル正規化
    let plain_samples = vec![
        -0.0_f32,
        -0.0_f32,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        0.25,
    ];
    let mut decoded = HashMap::new();
    decoded.insert(
        "c_plain".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(plain_samples)),
    );
    let plain_plan = single_track_plan(
        base_clip_plan("c_plain", 0, 100),
        0.0,
        0.0,
        vec![],
        None,
        1_000,
    );
    let plain_chunk = mix_audio_window(&plain_plan, &decoded, 0, 3);
    let plain_neg_zero = plain_chunk
        .samples
        .iter()
        .filter(|&&s| is_neg_zero_f32(s))
        .count();
    let plain_non_finite = plain_chunk
        .samples
        .iter()
        .filter(|s| !s.is_finite())
        .count();
    if plain_neg_zero > 0 || plain_non_finite > 0 {
        failures.push(format!(
            "plain_samples: neg_zero={plain_neg_zero} non_finite={plain_non_finite}"
        ));
    }

    // 1-b. ステートフル DSP（ウォームアップ・本処理双方に非有限値）でも後続音声が死なず -0.0 なし
    let mut dsp_samples = build_sine_clip(480, 0.4);
    dsp_samples[10 * 2] = f32::NAN;
    dsp_samples[10 * 2 + 1] = f32::INFINITY;
    dsp_samples[120 * 2] = f32::NEG_INFINITY;
    dsp_samples[120 * 2 + 1] = -0.0;
    let mut dsp_decoded = HashMap::new();
    dsp_decoded.insert(
        "c_dsp".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(dsp_samples)),
    );
    let mut dsp_clip = base_clip_plan("c_dsp", 0, 100);
    dsp_clip.audio_dsp = ClipAudioDspSpec {
        eq: AudioEqSpec {
            enabled: true,
            low_cut_hz: Some(80.0),
            low_gain_db: 2.0,
            mid_gain_db: -1.5,
            high_gain_db: 1.5,
        },
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: 5.0,
            feedback: 0.35,
            wet_mix: 0.3,
            ping_pong: false,
        },
        ..ClipAudioDspSpec::default()
    };
    let dsp_plan = single_track_plan(dsp_clip, 0.0, 0.0, vec![], None, 1_000);
    let dsp_chunk = mix_audio_window(&dsp_plan, &dsp_decoded, 64, 300);
    let dsp_neg_zero = dsp_chunk
        .samples
        .iter()
        .filter(|&&s| is_neg_zero_f32(s))
        .count();
    let dsp_non_finite = dsp_chunk.samples.iter().filter(|s| !s.is_finite()).count();
    if dsp_neg_zero > 0 || dsp_non_finite > 0 || dsp_chunk.master_peak_left <= 0.05 {
        failures.push(format!(
            "dsp_samples: neg_zero={dsp_neg_zero} non_finite={dsp_non_finite} peak_l={}",
            dsp_chunk.master_peak_left
        ));
    }

    // 1-c. master_voice_cleanup 後の再サニタイズ（-0.0 / 非有限値をバッファ本体へ残さない）
    let mut vc_samples = vec![-0.0_f32; 256];
    vc_samples[10] = f32::NAN;
    vc_samples[11] = f32::INFINITY;
    let mut vc_decoded = HashMap::new();
    vc_decoded.insert(
        "c_vc".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(vc_samples)),
    );
    let vc_spec =
        VoiceCleanupSpec::from_preset("interview_indoor").expect("interview_indoor preset exists");
    let vc_plan = single_track_plan(
        base_clip_plan("c_vc", 0, 100),
        0.0,
        0.0,
        vec![],
        Some(vc_spec),
        1_000,
    );
    let vc_chunk = mix_audio_window(&vc_plan, &vc_decoded, 0, 128);
    let vc_neg_zero = vc_chunk
        .samples
        .iter()
        .filter(|&&s| is_neg_zero_f32(s))
        .count();
    let vc_non_finite = vc_chunk.samples.iter().filter(|s| !s.is_finite()).count();
    if vc_neg_zero > 0 || vc_non_finite > 0 {
        failures.push(format!(
            "master_voice_cleanup: neg_zero={vc_neg_zero} non_finite={vc_non_finite}"
        ));
    }

    // 1-d. 逆転ダッキング区間（end_ms < start_ms）は全時刻で 1.0
    let inverted = DuckingWindow {
        rule_id: "inv".to_string(),
        trigger_track_id: "a_nar".to_string(),
        start_ms: 2_000,
        end_ms: 1_000,
        attenuation_db: -18.0,
        attack_ms: 500,
        release_ms: 500,
    };
    let mut inv_bad = Vec::new();
    for t in [0.5_f64, 1.0, 1.2, 1.5, 1.6, 2.0, 2.5] {
        let g = ducking_window_linear_gain(&inverted, t);
        if g.to_bits() != 1.0_f64.to_bits() {
            inv_bad.push(format!("t={t}=>{g}"));
        }
    }
    if !inv_bad.is_empty() {
        failures.push(format!("inverted_duck: {}", inv_bad.join(",")));
    }

    // 1-e. ゼロ長クリップ & 空クエリ窓の重複判定
    let zero_dur_plan = single_track_plan(
        base_clip_plan("c_zero", 2, 0),
        0.0,
        0.0,
        vec![],
        None,
        1_000,
    );
    let zero_hits = zero_dur_plan.clips_overlapping_window(0, 200).len();
    let normal_plan = single_track_plan(
        base_clip_plan("c_norm", 0, 100),
        0.0,
        0.0,
        vec![],
        None,
        1_000,
    );
    let empty_win_hits = normal_plan.clips_overlapping_window(50, 0).len();
    if zero_hits != 0 || empty_win_hits != 0 {
        failures.push(format!(
            "clips_overlapping_window: zero_dur_hits={zero_hits} empty_win_hits={empty_win_hits}"
        ));
    }

    // 1-f. start_frame = u64::MAX - 4 付近 + start_sample_override 重複クリップ + ダッキング
    let mut max_clip = base_clip_plan("c_max", 0, 100);
    max_clip.start_sample_override = Some(u64::MAX - 2);
    let max_duck = DuckingWindow {
        rule_id: "r_max".to_string(),
        trigger_track_id: "a_nar".to_string(),
        start_ms: 0,
        end_ms: u32::MAX,
        attenuation_db: -6.0,
        attack_ms: 10,
        release_ms: 10,
    };
    let mut max_decoded = HashMap::new();
    max_decoded.insert(
        "c_max".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(vec![0.25_f32; 16])),
    );
    let max_plan = single_track_plan(max_clip, 0.0, 0.0, vec![max_duck], None, 1_000);
    let max_res =
        std::panic::catch_unwind(|| mix_audio_window(&max_plan, &max_decoded, u64::MAX - 4, 8));
    match max_res {
        Ok(chunk) => {
            if chunk
                .samples
                .iter()
                .any(|s| !s.is_finite() || is_neg_zero_f32(*s))
            {
                failures.push("u64_max_boundary: non-finite or -0.0 output".to_string());
            }
        }
        Err(_) => {
            failures.push("u64_max_boundary: PANIC on start_frame + offset overflow".to_string())
        }
    }

    // 1-g. SHAU パケット検証（異常拒否・-0.0 正規化・余剰末尾バイト互換）
    let good_hdr = RenderedAudioChunk {
        project_id: "p".to_string(),
        revision: 1,
        mix_preset: AudioMixPreset::FullMix,
        sample_rate: AUDIO_SAMPLE_RATE,
        channels: 2,
        start_frame: 0,
        frame_count: 1,
        total_frames: 1,
        has_audio_output: true,
        samples: vec![0.1, -0.1],
        master_peak_left: 0.1,
        master_peak_right: 0.1,
        master_clipping: false,
        tracks: vec![],
    };
    let sr_zero = {
        let mut c = good_hdr.clone();
        c.sample_rate = 0;
        decode_audio_chunk_binary(&encode_audio_chunk_binary(&c)).is_some()
    };
    let ch_zero = {
        let mut c = good_hdr.clone();
        c.channels = 0;
        c.samples.clear();
        decode_audio_chunk_binary(&encode_audio_chunk_binary(&c)).is_some()
    };
    let neg_peak = {
        let mut c = good_hdr.clone();
        c.master_peak_left = -0.1;
        decode_audio_chunk_binary(&encode_audio_chunk_binary(&c)).is_some()
    };
    let nan_peak = {
        let mut c = good_hdr.clone();
        c.master_peak_right = f32::NAN;
        decode_audio_chunk_binary(&encode_audio_chunk_binary(&c)).is_some()
    };
    let nan_pcm = {
        let mut c = good_hdr.clone();
        c.samples = vec![f32::NAN, 0.1];
        decode_audio_chunk_binary(&encode_audio_chunk_binary(&c)).is_some()
    };
    let inf_pcm = {
        let mut c = good_hdr.clone();
        c.samples = vec![0.1, f32::INFINITY];
        decode_audio_chunk_binary(&encode_audio_chunk_binary(&c)).is_some()
    };
    let overflow_bytes = {
        let mut b = encode_audio_chunk_binary(&good_hdr);
        b[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        decode_audio_chunk_binary(&b).is_some()
    };
    let truncated_bytes = {
        let b = encode_audio_chunk_binary(&good_hdr);
        decode_audio_chunk_binary(&b[..b.len() - 1]).is_some()
    };
    if sr_zero
        || ch_zero
        || neg_peak
        || nan_peak
        || nan_pcm
        || inf_pcm
        || overflow_bytes
        || truncated_bytes
    {
        failures.push(format!(
            "shau_reject: sr0={sr_zero} ch0={ch_zero} neg_pk={neg_peak} nan_pk={nan_peak} nan_pcm={nan_pcm} inf_pcm={inf_pcm} ovf={overflow_bytes} trunc={truncated_bytes}"
        ));
    }

    let neg_zero_pkt = RenderedAudioChunk {
        master_peak_left: -0.0,
        master_peak_right: -0.0,
        samples: vec![-0.0, -0.0],
        ..good_hdr.clone()
    };
    let decoded_nz = decode_audio_chunk_binary(&encode_audio_chunk_binary(&neg_zero_pkt));
    match decoded_nz {
        Some(d) => {
            if is_neg_zero_f32(d.master_peak_left)
                || is_neg_zero_f32(d.master_peak_right)
                || d.samples.iter().any(|&s| is_neg_zero_f32(s))
            {
                failures.push("shau_neg_zero: -0.0 not normalized to +0.0".to_string());
            }
        }
        None => failures.push("shau_neg_zero: valid -0.0 packet rejected".to_string()),
    }

    let mut with_trailing = encode_audio_chunk_binary(&good_hdr);
    with_trailing.extend_from_slice(&[0xde, 0xad, 0xbe, 0xef]);
    let decoded_trailing = decode_audio_chunk_binary(&with_trailing);
    if decoded_trailing.as_ref().map(|d| d.samples.len()) != Some(2) {
        failures.push("shau_trailing: failed to decode packet with trailing bytes".to_string());
    }

    println!("SCENARIO1_FAILURES={}", failures.len());
    for f in &failures {
        println!("  FAIL: {f}");
    }
    assert!(failures.is_empty(), "scenario 1 failed: {failures:?}");
}

#[test]
fn scenario_2_large_windows_duplicate_ids_and_baseline_parity() {
    let frames = 480usize;
    let samples = build_sine_clip(frames, 0.2);
    let mut decoded = HashMap::new();
    decoded.insert(
        "c_dup".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(samples.clone())),
    );

    // 2-a. 単一ベースライン vs 重複 clip_id / 重複 track_id の決定的合算
    let single_plan = single_track_plan(
        base_clip_plan("c_dup", 0, 100),
        0.0,
        0.0,
        vec![],
        None,
        1_000,
    );
    let single = mix_audio_window(&single_plan, &decoded, 0, frames);

    let mut dup_clip_plan = single_plan.clone();
    dup_clip_plan.tracks[0]
        .clips
        .push(base_clip_plan("c_dup", 0, 100));
    let dup_clip = mix_audio_window(&dup_clip_plan, &decoded, 0, frames);
    assert!((dup_clip.master_peak_left - single.master_peak_left * 2.0).abs() < 1e-5);

    let mut dup_track_plan = single_plan.clone();
    dup_track_plan.tracks.push(single_plan.tracks[0].clone());
    let dup_track = mix_audio_window(&dup_track_plan, &decoded, 0, frames);
    assert!((dup_track.master_peak_left - single.master_peak_left * 2.0).abs() < 1e-5);

    // 2-b. 320 個の重複 +20 dB ダッキング区間
    let windows: Vec<DuckingWindow> = (0..320)
        .map(|i| DuckingWindow {
            rule_id: format!("d_{i}"),
            trigger_track_id: "a_nar".to_string(),
            start_ms: 0,
            end_ms: 100,
            attenuation_db: 20.0,
            attack_ms: 10,
            release_ms: 10,
        })
        .collect();
    let mut tiny_decoded = HashMap::new();
    tiny_decoded.insert(
        "c_dup".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(build_sine_clip(
            frames, 1e-12,
        ))),
    );
    let many_plan = single_track_plan(
        base_clip_plan("c_dup", 0, 100),
        0.0,
        0.0,
        windows,
        None,
        1_000,
    );
    let many_chunk = mix_audio_window(&many_plan, &tiny_decoded, 0, frames);
    assert!(many_chunk
        .samples
        .iter()
        .all(|s| s.is_finite() && !is_neg_zero_f32(*s)));
    assert!(many_chunk.master_peak_left > 0.0 && many_chunk.master_peak_right > 0.0);

    // 2-c. クロスプラットフォーム量子化ベースライン（パン・フェード・ダッキング合成）
    let long_frames = 2_400usize;
    let mut base_decoded = HashMap::new();
    base_decoded.insert(
        "c_base".to_string(),
        Arc::new(DecodedClipAudio::from_interleaved(build_sine_clip(
            long_frames,
            0.35,
        ))),
    );
    let mut base_clip = base_clip_plan("c_base", 0, 50);
    base_clip.clip_gain_db = 1.5;
    base_clip.fade_in_ms = 10;
    base_clip.fade_out_ms = 10;
    let base_ducks = vec![
        DuckingWindow {
            rule_id: "r1".to_string(),
            trigger_track_id: "a_nar".to_string(),
            start_ms: 15,
            end_ms: 35,
            attenuation_db: -10.0,
            attack_ms: 5,
            release_ms: 5,
        },
        DuckingWindow {
            rule_id: "r2".to_string(),
            trigger_track_id: "a_nar2".to_string(),
            start_ms: 25,
            end_ms: 45,
            attenuation_db: -4.0,
            attack_ms: 5,
            release_ms: 5,
        },
    ];
    let base_plan = single_track_plan(base_clip, -0.25, -2.0, base_ducks, None, 1_000);
    let base_chunk = mix_audio_window(&base_plan, &base_decoded, 0, long_frames);
    let (q_hash, near_half) = quantized_fnv1a_f32(&base_chunk.samples);
    let rms_l = (base_chunk
        .samples
        .iter()
        .step_by(2)
        .map(|&s| f64::from(s) * f64::from(s))
        .sum::<f64>()
        / long_frames as f64)
        .sqrt();
    let rms_r = (base_chunk
        .samples
        .iter()
        .skip(1)
        .step_by(2)
        .map(|&s| f64::from(s) * f64::from(s))
        .sum::<f64>()
        / long_frames as f64)
        .sqrt();
    println!(
        "SCENARIO2_BASELINE q_hash=0x{q_hash:016x} near_half={near_half} peak_l={:.6} peak_r={:.6} rms_l={rms_l:.6} rms_r={rms_r:.6} dup_ratio={:.4}",
        base_chunk.master_peak_left,
        base_chunk.master_peak_right,
        dup_clip.master_peak_left / single.master_peak_left,
    );
    assert!(base_chunk
        .samples
        .iter()
        .all(|s| s.is_finite() && !is_neg_zero_f32(*s)));
    // 変更前（origin/main）の通常入力ステレオミックスとクロスプラットフォーム許容誤差内で一致
    assert!(
        (f64::from(base_chunk.master_peak_left) - 0.319337).abs() <= 1e-5,
        "peak_l baseline mismatch: {}",
        base_chunk.master_peak_left
    );
    assert!(
        (f64::from(base_chunk.master_peak_right) - 0.239503).abs() <= 1e-5,
        "peak_r baseline mismatch: {}",
        base_chunk.master_peak_right
    );
    assert!(rms_l > rms_r && rms_r > 0.05);
    assert!(
        (dup_clip.master_peak_left / single.master_peak_left - 2.0).abs() <= 1e-5
            && (dup_track.master_peak_left / single.master_peak_left - 2.0).abs() <= 1e-5
    );
}

#[test]
fn scenario_3_export_encoding_key_hygiene_and_boundary_defense() {
    let mut failures = Vec::new();

    // 3-a. ExportQuality::parse_preset_key 衛生検査
    let valid_presets = [
        ("draft", ExportQuality::Draft),
        ("  LIGHTWEIGHT  ", ExportQuality::Draft),
        ("balanced", ExportQuality::Balanced),
        ("Standard", ExportQuality::Balanced),
        ("sns_standard", ExportQuality::Balanced),
        ("social_high", ExportQuality::SocialHigh),
        (" high ", ExportQuality::SocialHigh),
        ("MASTER", ExportQuality::Master),
    ];
    for (raw, expected) in valid_presets {
        if ExportQuality::parse_preset_key(raw) != Some(expected) {
            failures.push(format!("valid_preset rejected: {raw:?}"));
        }
    }

    let forbidden_chars = [
        '\t', '\n', '\r', '\x0b', '\x0c', '\0', '\x7f', '\u{0085}', '\u{2028}', '\u{2029}',
        '\u{feff}', '\u{00a0}', '\u{3000}', '\u{200b}',
    ];
    for ch in forbidden_chars {
        for bad in [
            format!("{ch}draft"),
            format!("draft{ch}"),
            format!("dr{ch}aft"),
        ] {
            if ExportQuality::parse_preset_key(&bad).is_some() {
                failures.push(format!("parse_preset_key accepted {bad:?}"));
            }
            if ExportQuality::parse_key(&bad).is_some()
                || EncoderSpeed::parse_key(&bad).is_some()
                || FrameRateMode::parse_key(&bad).is_some()
                || LoudnessPreset::parse_key(&bad).is_some()
            {
                failures.push(format!("parse_key accepted {bad:?}"));
            }
        }
    }

    // 3-b. validate() 境界値検査
    let ok_cases = [
        VideoEncodingSettings {
            crf: Some(0),
            video_bitrate_kbps: Some(MIN_VIDEO_BITRATE_KBPS),
            loudness_target_lufs: Some(-70.0),
            true_peak_dbtp: Some(-9.0),
            range_start_ms: Some(100),
            range_end_ms: Some(101),
            ..VideoEncodingSettings::default()
        },
        VideoEncodingSettings {
            crf: Some(MAX_CRF),
            video_bitrate_kbps: Some(MAX_VIDEO_BITRATE_KBPS),
            loudness_target_lufs: Some(-5.0),
            true_peak_dbtp: Some(-0.0), // 数値上 0.0（上限許容端）として受理
            ..VideoEncodingSettings::default()
        },
    ];
    for (idx, s) in ok_cases.iter().enumerate() {
        if let Err(e) = s.validate() {
            failures.push(format!("validate ok_case[{idx}] failed: {e}"));
        }
    }

    let err_cases = [
        VideoEncodingSettings {
            crf: Some(52),
            ..Default::default()
        },
        VideoEncodingSettings {
            video_bitrate_kbps: Some(99),
            ..Default::default()
        },
        VideoEncodingSettings {
            video_bitrate_kbps: Some(200_001),
            ..Default::default()
        },
        VideoEncodingSettings {
            video_bitrate_kbps: Some(u32::MAX),
            ..Default::default()
        },
        VideoEncodingSettings {
            loudness_target_lufs: Some(-70.01),
            ..Default::default()
        },
        VideoEncodingSettings {
            loudness_target_lufs: Some(-4.99),
            ..Default::default()
        },
        VideoEncodingSettings {
            loudness_target_lufs: Some(f64::NAN),
            ..Default::default()
        },
        VideoEncodingSettings {
            loudness_target_lufs: Some(f64::INFINITY),
            ..Default::default()
        },
        VideoEncodingSettings {
            loudness_target_lufs: Some(f64::NEG_INFINITY),
            ..Default::default()
        },
        VideoEncodingSettings {
            loudness_target_lufs: Some(-0.0),
            ..Default::default()
        },
        VideoEncodingSettings {
            true_peak_dbtp: Some(-9.01),
            ..Default::default()
        },
        VideoEncodingSettings {
            true_peak_dbtp: Some(0.01),
            ..Default::default()
        },
        VideoEncodingSettings {
            true_peak_dbtp: Some(f64::NAN),
            ..Default::default()
        },
        VideoEncodingSettings {
            true_peak_dbtp: Some(f64::INFINITY),
            ..Default::default()
        },
        VideoEncodingSettings {
            true_peak_dbtp: Some(f64::NEG_INFINITY),
            ..Default::default()
        },
        VideoEncodingSettings {
            range_start_ms: Some(100),
            range_end_ms: Some(100),
            ..Default::default()
        },
        VideoEncodingSettings {
            range_start_ms: Some(101),
            range_end_ms: Some(100),
            ..Default::default()
        },
        VideoEncodingSettings {
            range_start_ms: Some(u32::MAX),
            range_end_ms: Some(u32::MAX),
            ..Default::default()
        },
    ];
    for (idx, s) in err_cases.iter().enumerate() {
        if !matches!(s.validate(), Err(TimelineError::InvalidSpec(_))) {
            failures.push(format!("validate err_case[{idx}] accepted"));
        }
    }

    // 3-c. validate() を経ない resolve() / resolve_rational() 境界防御
    let bad_crf = VideoEncodingSettings {
        crf: Some(99),
        ..Default::default()
    }
    .resolve(30, None);
    if bad_crf.rate_control
        != (VideoRateControl::ConstantQuality {
            speed: EncoderSpeed::Slow,
            crf: MAX_CRF,
        })
    {
        failures.push(format!(
            "resolve crf=99 not clamped: {:?}",
            bad_crf.rate_control
        ));
    }

    let bad_kbps_lo = VideoEncodingSettings {
        video_bitrate_kbps: Some(0),
        ..Default::default()
    }
    .resolve(30, None);
    let bad_kbps_hi = VideoEncodingSettings {
        video_bitrate_kbps: Some(u32::MAX),
        ..Default::default()
    }
    .resolve(30, None);
    if !matches!(
        bad_kbps_lo.rate_control,
        VideoRateControl::AverageBitrateCap {
            kbps: MIN_VIDEO_BITRATE_KBPS,
            ..
        }
    ) || !matches!(
        bad_kbps_hi.rate_control,
        VideoRateControl::AverageBitrateCap {
            kbps: MAX_VIDEO_BITRATE_KBPS,
            ..
        }
    ) {
        failures.push(format!(
            "resolve bitrate not clamped: lo={:?} hi={:?}",
            bad_kbps_lo.rate_control, bad_kbps_hi.rate_control
        ));
    }

    let off_nan = VideoEncodingSettings {
        loudness: LoudnessPreset::Off,
        loudness_target_lufs: Some(f64::NAN),
        true_peak_dbtp: Some(-0.0),
        ..Default::default()
    }
    .resolve(30, None);
    match off_nan.loudness {
        Some(t) => {
            if t.integrated_lufs != SOCIAL_LOUDNESS_LUFS
                || t.true_peak_dbtp != 0.0
                || is_neg_zero_f64(t.true_peak_dbtp)
            {
                failures.push(format!("resolve off+NaN/-0.0 unexpected target: {t:?}"));
            }
        }
        None => failures.push("resolve off+NaN returned None".to_string()),
    }

    let social_inf = VideoEncodingSettings {
        loudness: LoudnessPreset::Social,
        loudness_target_lufs: Some(f64::INFINITY),
        true_peak_dbtp: Some(f64::NAN),
        ..Default::default()
    }
    .resolve(30, None);
    if social_inf
        .loudness
        .map(|t| (t.integrated_lufs, t.true_peak_dbtp))
        != Some((SOCIAL_LOUDNESS_LUFS, SOCIAL_TRUE_PEAK_DBTP))
    {
        failures.push(format!(
            "resolve social+Inf/NaN unexpected: {:?}",
            social_inf.loudness
        ));
    }

    let social_clamped = VideoEncodingSettings {
        loudness: LoudnessPreset::Social,
        loudness_target_lufs: Some(-999.0),
        true_peak_dbtp: Some(10.0),
        ..Default::default()
    }
    .resolve(30, None);
    if social_clamped
        .loudness
        .map(|t| (t.integrated_lufs, t.true_peak_dbtp))
        != Some((-70.0, 0.0))
    {
        failures.push(format!(
            "resolve social clamped unexpected: {:?}",
            social_clamped.loudness
        ));
    }

    for invalid_src in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -0.0, -24.0] {
        let r = VideoEncodingSettings {
            frame_rate_mode: FrameRateMode::MatchSource,
            ..Default::default()
        }
        .resolve(30, Some(invalid_src));
        if r.frame_rate.source_fps.is_some() {
            failures.push(format!(
                "resolve kept invalid source_fps={invalid_src:?}: {:?}",
                r.frame_rate.source_fps
            ));
        }
    }
    for out_of_range_src in [0.5, 240.1, 1_000.0] {
        let r = VideoEncodingSettings {
            frame_rate_mode: FrameRateMode::MatchSource,
            ..Default::default()
        }
        .resolve(30, Some(out_of_range_src));
        if r.frame_rate.output_fps != 30
            || r.frame_rate.source_fps != Some(out_of_range_src)
            || r.frame_rate.note.is_none()
        {
            failures.push(format!(
                "resolve out_of_range source_fps={out_of_range_src}: {:?}",
                r.frame_rate
            ));
        }
    }

    let req_zero = VideoEncodingSettings::default().resolve(0, None);
    let req_bad_rat_zero =
        VideoEncodingSettings::default().resolve_rational(RationalFps { num: 0, den: 0 }, None);
    let req_bad_rat_hi =
        VideoEncodingSettings::default().resolve_rational(RationalFps { num: 1_000, den: 1 }, None);
    if req_zero.frame_rate.output_fps != 1
        || req_bad_rat_zero.frame_rate.output_fps != 1
        || req_bad_rat_zero.frame_rate.effective_output_fps().den == 0
        || req_bad_rat_hi.frame_rate.output_fps != 240
    {
        failures.push(format!(
            "resolve invalid requested_fps: zero={:?} rat0={:?} rat_hi={:?}",
            req_zero.frame_rate, req_bad_rat_zero.frame_rate, req_bad_rat_hi.frame_rate
        ));
    }

    println!("SCENARIO3_FAILURES={}", failures.len());
    for f in &failures {
        println!("  FAIL: {f}");
    }
    assert!(failures.is_empty(), "scenario 3 failed: {failures:?}");
}

#[test]
fn scenario_4_applied_loudness_non_finite_neg_zero_and_extreme_diff() {
    let mut failures = Vec::new();
    let target = sample_target();
    let before = sample_before();

    // 4-a. 正常達成分・境界・未達・ピーク超過
    let reached = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: -15.0,
            true_peak_dbtp: -1.0,
        }),
    );
    if reached.target_reached != Some(true) || reached.note.is_some() {
        failures.push(format!("boundary reached failed: {reached:?}"));
    }
    let missed = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: -16.5,
            true_peak_dbtp: -1.0,
        }),
    );
    if missed.target_reached != Some(false)
        || !missed
            .note
            .as_deref()
            .is_some_and(|n| n.starts_with("真のピークを優先したため"))
    {
        failures.push(format!("missed LU failed: {missed:?}"));
    }
    let peak_over = AppliedLoudness::normalized(
        target,
        before,
        Ok(OutputLoudness {
            integrated_lufs: -14.0,
            true_peak_dbtp: -0.5,
        }),
    );
    if peak_over.target_reached != Some(false)
        || !peak_over
            .note
            .as_deref()
            .is_some_and(|n| n.starts_with("真のピークを優先したため"))
    {
        failures.push(format!("peak over failed: {peak_over:?}"));
    }

    // 4-b. 実測非有限 / Err（target が非有限でも #797 優先）
    let bad_target_inf = LoudnessTarget {
        integrated_lufs: f64::NAN,
        true_peak_dbtp: f64::INFINITY,
        loudness_range_lu: f64::NEG_INFINITY,
    };
    for (label, t, out) in [
        (
            "out_nan",
            target,
            Ok(OutputLoudness {
                integrated_lufs: f64::NAN,
                true_peak_dbtp: -1.0,
            }),
        ),
        (
            "out_inf",
            target,
            Ok(OutputLoudness {
                integrated_lufs: -14.0,
                true_peak_dbtp: f64::INFINITY,
            }),
        ),
        (
            "out_ninf",
            target,
            Ok(OutputLoudness {
                integrated_lufs: f64::NEG_INFINITY,
                true_peak_dbtp: -1.0,
            }),
        ),
        ("out_err", target, Err("ffmpeg failed".to_string())),
        (
            "both_bad",
            bad_target_inf,
            Ok(OutputLoudness {
                integrated_lufs: f64::NAN,
                true_peak_dbtp: -1.0,
            }),
        ),
    ] {
        let r = AppliedLoudness::normalized(t, before, out);
        if r.measured_output.is_some()
            || r.target_reached.is_some()
            || !r
                .note
                .as_deref()
                .is_some_and(|n| n.starts_with("書き出したファイルの音の大きさを測れませんでした:"))
        {
            failures.push(format!("{label}: {r:?}"));
        }
    }

    // 4-c. 実測有限 + target 非有限（特に +Inf dBTP 目標と +50 dBTP 実測での誤合格ゼロ）
    let target_cases = [
        (
            "t_i_nan",
            LoudnessTarget {
                integrated_lufs: f64::NAN,
                ..target
            },
        ),
        (
            "t_i_inf",
            LoudnessTarget {
                integrated_lufs: f64::INFINITY,
                ..target
            },
        ),
        (
            "t_i_ninf",
            LoudnessTarget {
                integrated_lufs: f64::NEG_INFINITY,
                ..target
            },
        ),
        (
            "t_tp_nan",
            LoudnessTarget {
                true_peak_dbtp: f64::NAN,
                ..target
            },
        ),
        (
            "t_tp_inf",
            LoudnessTarget {
                true_peak_dbtp: f64::INFINITY,
                ..target
            },
        ),
        (
            "t_tp_ninf",
            LoudnessTarget {
                true_peak_dbtp: f64::NEG_INFINITY,
                ..target
            },
        ),
        (
            "t_lra_nan",
            LoudnessTarget {
                loudness_range_lu: f64::NAN,
                ..target
            },
        ),
        (
            "t_lra_inf",
            LoudnessTarget {
                loudness_range_lu: f64::INFINITY,
                ..target
            },
        ),
    ];
    for (label, t) in target_cases {
        let out = OutputLoudness {
            integrated_lufs: -14.0,
            true_peak_dbtp: if label == "t_tp_inf" { 50.0 } else { -1.0 },
        };
        let r = AppliedLoudness::normalized(t, before, Ok(out));
        if r.measured_output != Some(out)
            || r.target_reached.is_some()
            || r.note.as_deref()
                != Some("ラウドネス目標に非有限値が含まれているため判定できませんでした")
        {
            failures.push(format!("{label}: got {r:?}"));
        }
    }

    // 4-d. 有限値差分オーバーフロー（f64::MAX - (-f64::MAX) = +Inf）
    let ovf_diff = AppliedLoudness::normalized(
        LoudnessTarget {
            integrated_lufs: -f64::MAX,
            ..target
        },
        before,
        Ok(OutputLoudness {
            integrated_lufs: f64::MAX,
            true_peak_dbtp: -1.0,
        }),
    );
    if ovf_diff.target_reached != Some(false)
        || !ovf_diff
            .note
            .as_deref()
            .is_some_and(|n| n.starts_with("真のピークを優先したため"))
    {
        failures.push(format!("extreme finite diff failed: {ovf_diff:?}"));
    }

    // 4-e. -0.0 正規化（normalized および skipped）＋ #882 互換 -inf 保持
    let nz_target = LoudnessTarget {
        integrated_lufs: -0.0,
        true_peak_dbtp: -0.0,
        loudness_range_lu: -0.0,
    };
    let nz_before = LoudnessMeasurement {
        integrated_lufs: -0.0,
        true_peak_dbtp: -0.0,
        loudness_range_lu: -0.0,
        threshold_lufs: -0.0,
        target_offset_lu: -0.0,
    };
    let nz_out = OutputLoudness {
        integrated_lufs: -0.0,
        true_peak_dbtp: -0.0,
    };
    let nz_norm = AppliedLoudness::normalized(nz_target, nz_before, Ok(nz_out));
    check_no_neg_zero_target(nz_norm.target.unwrap(), "norm", &mut failures);
    check_no_neg_zero_before(nz_norm.measured_before.unwrap(), "norm", &mut failures);
    let mo = nz_norm.measured_output.unwrap();
    if is_neg_zero_f64(mo.integrated_lufs) || is_neg_zero_f64(mo.true_peak_dbtp) {
        failures.push(format!("norm output kept -0.0: {mo:?}"));
    }

    let silent_before = LoudnessMeasurement {
        integrated_lufs: f64::NEG_INFINITY,
        true_peak_dbtp: f64::NEG_INFINITY,
        loudness_range_lu: -0.0,
        threshold_lufs: f64::NEG_INFINITY,
        target_offset_lu: -0.0,
    };
    let skipped = AppliedLoudness::skipped(nz_target, Some(silent_before), "無音のためスキップ");
    check_no_neg_zero_target(skipped.target.unwrap(), "skipped", &mut failures);
    let sb = skipped.measured_before.unwrap();
    check_no_neg_zero_before(sb, "skipped", &mut failures);
    if sb.integrated_lufs != f64::NEG_INFINITY
        || sb.true_peak_dbtp != f64::NEG_INFINITY
        || sb.threshold_lufs != f64::NEG_INFINITY
    {
        failures.push(format!("skipped altered -inf (#882 regression): {sb:?}"));
    }

    println!("SCENARIO4_FAILURES={}", failures.len());
    for f in &failures {
        println!("  FAIL: {f}");
    }
    assert!(failures.is_empty(), "scenario 4 failed: {failures:?}");
}
