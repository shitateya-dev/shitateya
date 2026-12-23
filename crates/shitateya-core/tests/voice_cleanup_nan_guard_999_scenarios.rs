//! 利用者シナリオ: 音声ノイズ除去における異常値（NaN/±Inf）混入からの復旧、
//! 正常入力時の処理結果維持、および日本語プリセット名の文字数上限判定（Issue #999）。

use std::f64::consts::PI;

use shitateya_core::features::timeline::domain::{
    encode_stereo_f32_pcm_to_wav_i16_bytes, VoiceCleanupProcessor, VoiceCleanupSpec,
    AUDIO_SAMPLE_RATE,
};

fn build_active_spec() -> VoiceCleanupSpec {
    VoiceCleanupSpec::from_preset("interview_indoor").expect("interview_indoor preset exists")
}

fn rms_f32(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    (sum_sq / samples.len() as f64).sqrt()
}

fn wav_tail_stats(wav_bytes: &[u8], start_frame: usize, end_frame: usize) -> (f64, i16) {
    let pcm = &wav_bytes[44..];
    let start = start_frame * 4;
    let end = end_frame * 4;
    let slice = &pcm[start..end];
    let mut sum_sq = 0.0_f64;
    let mut max_abs: i16 = 0;
    let mut count = 0_usize;
    for chunk in slice.as_chunks::<2>().0 {
        let s = i16::from_le_bytes([chunk[0], chunk[1]]);
        let norm = f64::from(s) / 32767.0;
        sum_sq += norm * norm;
        max_abs = max_abs.max(s.saturating_abs());
        count += 1;
    }
    let rms = if count > 0 {
        (sum_sq / count as f64).sqrt()
    } else {
        0.0
    };
    (rms, max_abs)
}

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

#[test]
fn scenario_1_non_finite_samples_do_not_poison_trailing_audio() {
    let sr = AUDIO_SAMPLE_RATE;
    let total_frames = 12_000_usize;
    let mut samples = Vec::with_capacity(total_frames * 2);

    for i in 0..total_frames {
        let t = i as f64 / f64::from(sr);
        let v = (0.35 * (2.0 * PI * 400.0 * t).sin()) as f32;
        samples.push(v);
        samples.push(v);
    }

    // 途中に非数値・正負の無限大を左右双方へ混入
    samples[2_000 * 2] = f32::NAN;
    samples[2_000 * 2 + 1] = f32::INFINITY;
    samples[2_001 * 2] = f32::NEG_INFINITY;
    samples[2_001 * 2 + 1] = f32::NAN;

    let spec = build_active_spec();
    let mut processor = VoiceCleanupProcessor::new(&spec, sr);
    assert!(
        processor.is_active(),
        "voice cleanup processor must be active"
    );
    processor.process_interleaved_stereo_in_place(&mut samples);

    let non_finite_count = samples.iter().filter(|s| !s.is_finite()).count();
    let tail_float = &samples[6_000 * 2..12_000 * 2];
    let tail_float_rms = rms_f32(tail_float);

    let wav_bytes = encode_stereo_f32_pcm_to_wav_i16_bytes(&samples, sr);
    let (tail_wav_rms, tail_wav_max_i16) = wav_tail_stats(&wav_bytes, 6_000, 12_000);

    println!(
        "SCENARIO1 non_finite={non_finite_count} tail_float_rms={tail_float_rms:.6} tail_wav_rms={tail_wav_rms:.6} tail_wav_max_i16={tail_wav_max_i16}"
    );

    assert_eq!(
        non_finite_count, 0,
        "処理後に非有限サンプルが残ってはいけません (検出数: {non_finite_count})"
    );
    assert!(
        tail_float_rms > 0.1,
        "異常値混入後の後半 float RMS が失われています: {tail_float_rms}"
    );
    assert!(
        tail_wav_rms > 0.1 && tail_wav_max_i16 > 5_000,
        "異常値混入後の後半 WAV 音声が無音化しています: rms={tail_wav_rms}, max_i16={tail_wav_max_i16}"
    );
}

#[test]
fn scenario_2_finite_stereo_audio_output_is_preserved_and_active() {
    let sr = AUDIO_SAMPLE_RATE;
    let total_frames = 4_096_usize;
    let mut original = Vec::with_capacity(total_frames * 2);

    for i in 0..total_frames {
        let t = i as f64 / f64::from(sr);
        let s = 0.25 * (2.0 * PI * 400.0 * t).sin()
            + 0.15 * (2.0 * PI * 7_000.0 * t).sin()
            + 0.15 * (2.0 * PI * 50.0 * t).sin();
        original.push(s as f32);
        original.push((s * 0.8) as f32);
    }

    let mut processed = original.clone();
    let spec = build_active_spec();
    let mut processor = VoiceCleanupProcessor::new(&spec, sr);
    processor.process_interleaved_stereo_in_place(&mut processed);

    let non_finite_count = processed.iter().filter(|s| !s.is_finite()).count();
    let in_rms = rms_f32(&original);
    let out_rms = rms_f32(&processed);
    let diff_energy: f64 = original
        .iter()
        .zip(&processed)
        .map(|(a, b)| {
            let d = f64::from(*a - *b);
            d * d
        })
        .sum();
    let hash = fnv1a_f32_bits(&processed);

    println!(
        "SCENARIO2 non_finite={non_finite_count} in_rms={in_rms:.6} out_rms={out_rms:.6} diff_energy={diff_energy:.6} fnv1a=0x{hash:016x}"
    );

    assert_eq!(non_finite_count, 0);
    assert!(out_rms > 0.05, "出力 RMS が異常に低い: {out_rms}");
    assert!(
        diff_energy > 1.0,
        "音声ノイズ除去フィルターが実際に適用されていません"
    );
    // 変更前（origin/main）の同一入力に対する出力ビットハッシュと完全一致を確認
    assert_eq!(
        hash, 0xc6da_528d_bc9c_84cc,
        "正常な有限値入力に対する処理結果が変更前と一致していません"
    );
}

#[test]
fn scenario_3_japanese_preset_id_length_is_validated_by_chars() {
    let mut spec = build_active_spec();

    let jp_30: String = "あ".repeat(30); // 30 chars, 90 UTF-8 bytes
    let jp_64: String = "音".repeat(64); // 64 chars, 192 UTF-8 bytes
    let jp_65: String = "声".repeat(65); // 65 chars, 195 UTF-8 bytes
    let ascii_65: String = "a".repeat(65); // 65 chars, 65 UTF-8 bytes

    spec.preset_id = jp_30.clone();
    let res_jp_30 = spec.validate();
    spec.preset_id = jp_64.clone();
    let res_jp_64 = spec.validate();
    spec.preset_id = jp_65.clone();
    let res_jp_65 = spec.validate();
    spec.preset_id = ascii_65.clone();
    let res_ascii_65 = spec.validate();

    println!(
        "SCENARIO3 jp_30(bytes={})={:?} jp_64(bytes={})={:?} jp_65(bytes={})={:?} ascii_65(bytes={})={:?}",
        jp_30.len(),
        res_jp_30.is_ok(),
        jp_64.len(),
        res_jp_64.is_ok(),
        jp_65.len(),
        res_jp_65.is_ok(),
        ascii_65.len(),
        res_ascii_65.is_ok(),
    );

    assert!(
        res_jp_30.is_ok(),
        "30文字の日本語プリセット名が拒否されました: {res_jp_30:?}"
    );
    assert!(
        res_jp_64.is_ok(),
        "64文字の日本語プリセット名が拒否されました: {res_jp_64:?}"
    );
    assert!(
        res_jp_65.is_err(),
        "65文字の日本語プリセット名が通過してしまいました"
    );
    assert!(
        res_ascii_65.is_err(),
        "65文字のASCIIプリセット名が通過してしまいました"
    );
}
