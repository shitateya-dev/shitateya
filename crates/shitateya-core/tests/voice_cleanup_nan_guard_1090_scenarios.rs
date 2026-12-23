//! 利用者シナリオ: 音声クリア化の非有限設定値・出力オーバーフロー保護（Issue #1090）。
//!
//! 非 GUI の音声クリア化ドメイン層に対し、話し声強調・歯擦音低減・明瞭度の非有限値
//! （`NaN` / `±Infinity`）や極大なステレオ PCM 入力（`f32::MAX` 付近による `f64 -> f32`
//! オーバーフロー）を与えても、異常項目のみを無効な中立値 `0.0` へ退避させ、確認用フィルタ段・
//! 書き出し用フィルタ指示・音声処理結果がいずれも破損値を含まず、通常の有限設定では
//! 修正前と完全一致することを検証する。

use std::f64::consts::PI;

use shitateya_core::features::timeline::domain::{
    build_voice_cleanup_ffmpeg_filters, build_voice_cleanup_filter_stages, HumRemovalMode,
    VoiceCleanupProcessor, VoiceCleanupSpec, AUDIO_SAMPLE_RATE,
};

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
}

fn contains_non_finite_token(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    for needle in [b"nan".as_slice(), b"inf".as_slice()] {
        let mut start = 0;
        while let Some(pos) = lower[start..].find(std::str::from_utf8(needle).unwrap()) {
            let abs = start + pos;
            let before_ok = abs == 0 || !bytes[abs - 1].is_ascii_alphabetic();
            let after_idx = abs + needle.len();
            let after_ok = after_idx >= bytes.len() || !bytes[after_idx].is_ascii_alphabetic();
            if before_ok && after_ok {
                return true;
            }
            start = abs + 1;
        }
    }
    false
}

fn neutral_enabled_spec() -> VoiceCleanupSpec {
    VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 0.0,
        rumble_cut_hz: 0,
        de_esser_reduction_db: 0.0,
        de_esser_freq_hz: 6_800,
        hum_removal_mode: HumRemovalMode::Off,
        clarity_boost_db: 0.0,
        bypassed: false,
    }
}

#[test]
fn voice_cleanup_guards_non_finite_params_and_pcm_overflow() {
    let mut bad_cases: Vec<(&str, usize, usize)> = Vec::new();
    let non_finite_vals = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

    // 1. has_active_processing / is_effective
    let mut active_checked = 0usize;
    let mut active_failed = 0usize;
    for v in non_finite_vals {
        let mut s_iso = neutral_enabled_spec();
        s_iso.voice_isolation_pct = v;
        active_checked += 1;
        if s_iso.has_active_processing() || s_iso.is_effective() {
            active_failed += 1;
        }

        let mut s_deess = neutral_enabled_spec();
        s_deess.de_esser_reduction_db = v;
        active_checked += 1;
        if s_deess.has_active_processing() || s_deess.is_effective() {
            active_failed += 1;
        }

        let mut s_clarity = neutral_enabled_spec();
        s_clarity.clarity_boost_db = v;
        active_checked += 1;
        if s_clarity.has_active_processing() || s_clarity.is_effective() {
            active_failed += 1;
        }
    }
    // Combined all non-finite must still be inactive
    active_checked += 1;
    let all_nf = VoiceCleanupSpec {
        voice_isolation_pct: f64::INFINITY,
        de_esser_reduction_db: f64::INFINITY,
        clarity_boost_db: f64::INFINITY,
        ..neutral_enabled_spec()
    };
    if all_nf.has_active_processing() || all_nf.is_effective() {
        active_failed += 1;
    }
    // Single valid field alongside non-finite fields must stay active
    active_checked += 1;
    let mixed_active = VoiceCleanupSpec {
        voice_isolation_pct: f64::INFINITY,
        de_esser_reduction_db: 3.5,
        clarity_boost_db: f64::NAN,
        ..neutral_enabled_spec()
    };
    if !mixed_active.has_active_processing() || !mixed_active.is_effective() {
        active_failed += 1;
    }
    bad_cases.push(("active_eval", active_checked, active_failed));

    // 2. Preview stages & FFmpeg export filters (all non-finite & mixed parity)
    let mut filter_checked = 0usize;
    let mut filter_failed = 0usize;
    for v in non_finite_vals {
        for field in 0..3 {
            let mut spec = neutral_enabled_spec();
            match field {
                0 => spec.voice_isolation_pct = v,
                1 => spec.de_esser_reduction_db = v,
                _ => spec.clarity_boost_db = v,
            }
            filter_checked += 1;
            let stages = build_voice_cleanup_filter_stages(&spec, AUDIO_SAMPLE_RATE);
            let ffmpeg = build_voice_cleanup_ffmpeg_filters(&spec);
            if !stages.is_empty() || !ffmpeg.is_empty() {
                filter_failed += 1;
            }
        }
    }

    // Mixed: rumble_cut_hz=80 + clarity_boost_db=2.0 (valid) alongside Inf iso & Inf de-esser (dropped)
    filter_checked += 1;
    let mixed_spec = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: f64::INFINITY,
        rumble_cut_hz: 80,
        de_esser_reduction_db: f64::INFINITY,
        de_esser_freq_hz: 6_800,
        hum_removal_mode: HumRemovalMode::Off,
        clarity_boost_db: 2.0,
        bypassed: false,
    };
    let mixed_stages = build_voice_cleanup_filter_stages(&mixed_spec, AUDIO_SAMPLE_RATE);
    let mixed_ffmpeg = build_voice_cleanup_ffmpeg_filters(&mixed_spec);
    let stages_finite = mixed_stages
        .iter()
        .all(|s| s.frequency_hz.is_finite() && s.q.is_finite() && s.gain_db.is_finite());
    let ffmpeg_finite = mixed_ffmpeg.iter().all(|f| !contains_non_finite_token(f));
    if !stages_finite
        || !ffmpeg_finite
        || mixed_stages.len() != 2
        || mixed_ffmpeg.len() != 2
        || (mixed_stages[0].frequency_hz - 80.0).abs() > 1e-9
        || (mixed_stages[1].frequency_hz - 2_800.0).abs() > 1e-9
        || (mixed_stages[1].gain_db - 2.0).abs() > 1e-9
        || !mixed_ffmpeg[0].starts_with("highpass=f=80:")
        || !mixed_ffmpeg[1].starts_with("equalizer=f=2800:")
    {
        filter_failed += 1;
    }

    // Reverse mixed: NaN clarity + Inf iso + valid de-esser 4.5 dB
    filter_checked += 1;
    let mixed_spec_2 = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: f64::INFINITY,
        rumble_cut_hz: 0,
        de_esser_reduction_db: 4.5,
        de_esser_freq_hz: 7_200,
        hum_removal_mode: HumRemovalMode::Off,
        clarity_boost_db: f64::INFINITY,
        bypassed: false,
    };
    let mixed_stages_2 = build_voice_cleanup_filter_stages(&mixed_spec_2, AUDIO_SAMPLE_RATE);
    let mixed_ffmpeg_2 = build_voice_cleanup_ffmpeg_filters(&mixed_spec_2);
    if mixed_stages_2.len() != 1
        || mixed_ffmpeg_2.len() != 1
        || (mixed_stages_2[0].frequency_hz - 7_200.0).abs() > 1e-9
        || (mixed_stages_2[0].gain_db - (-4.5)).abs() > 1e-9
        || !mixed_ffmpeg_2[0].contains("f=7200:")
    {
        filter_failed += 1;
    }
    bad_cases.push(("filter_parity", filter_checked, filter_failed));

    // 3. Extreme PCM buffer processing (f32::MAX / -f32::MAX causing f64->f32 overflow + NaN/Inf inputs)
    let boost_spec = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 0.0,
        rumble_cut_hz: 0,
        de_esser_reduction_db: 0.0,
        de_esser_freq_hz: 6_800,
        hum_removal_mode: HumRemovalMode::Off,
        clarity_boost_db: 6.0,
        bypassed: false,
    };
    let mut proc = VoiceCleanupProcessor::new(&boost_spec, AUDIO_SAMPLE_RATE);
    let mut pcm = vec![
        f32::MAX,
        -f32::MAX,
        f32::MAX,
        -f32::MAX,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::MAX,
    ];
    proc.process_interleaved_stereo_in_place(&mut pcm);
    let pcm_checked = pcm.len();
    let pcm_failed = pcm.iter().filter(|s| !s.is_finite()).count();
    bad_cases.push(("pcm_overflow", pcm_checked, pcm_failed));

    for (label, checked, failed) in &bad_cases {
        eprintln!("ISSUE_1090_METRICS {label}: {failed}/{checked}");
    }

    // 4. Normal finite baseline hash check
    let baseline_spec = VoiceCleanupSpec {
        enabled: true,
        preset_id: "custom".to_string(),
        voice_isolation_pct: 55.0,
        rumble_cut_hz: 80,
        de_esser_reduction_db: 3.5,
        de_esser_freq_hz: 6_800,
        hum_removal_mode: HumRemovalMode::EastJp50Hz,
        clarity_boost_db: 2.0,
        bypassed: false,
    };
    let base_stages = build_voice_cleanup_filter_stages(&baseline_spec, AUDIO_SAMPLE_RATE);
    let base_ffmpeg = build_voice_cleanup_ffmpeg_filters(&baseline_spec);
    let mut base_proc = VoiceCleanupProcessor::new(&baseline_spec, AUDIO_SAMPLE_RATE);
    let mut base_pcm = Vec::with_capacity(64);
    for i in 0..32 {
        let t = f64::from(i) / f64::from(AUDIO_SAMPLE_RATE);
        let s = (0.3 * (2.0 * PI * 440.0 * t).sin()) as f32;
        base_pcm.push(s);
        base_pcm.push(-s * 0.5);
    }
    base_proc.process_interleaved_stereo_in_place(&mut base_pcm);

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for stage in &base_stages {
        fnv1a_update(&mut hash, &(stage.kind as u8).to_le_bytes());
        fnv1a_update(&mut hash, &stage.frequency_hz.to_bits().to_le_bytes());
        fnv1a_update(&mut hash, &stage.q.to_bits().to_le_bytes());
        fnv1a_update(&mut hash, &stage.gain_db.to_bits().to_le_bytes());
    }
    for f in &base_ffmpeg {
        fnv1a_update(&mut hash, f.as_bytes());
    }
    for &s in &base_pcm {
        fnv1a_update(&mut hash, &s.to_bits().to_le_bytes());
    }
    eprintln!("ISSUE_1090_BASELINE_HASH=0x{hash:016x}");
    assert_eq!(
        hash, 0x9a2e_05cd_6972_904e,
        "normal finite baseline changed unexpectedly"
    );

    let total_failed: usize = bad_cases.iter().map(|(_, _, f)| *f).sum();
    assert_eq!(
        total_failed, 0,
        "non-finite / overflow guard failures detected: {bad_cases:?}"
    );
}
