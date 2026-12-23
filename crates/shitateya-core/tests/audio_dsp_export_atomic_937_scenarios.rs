use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::features::audio_dsp::adapters::FfmpegAudioProcessor;
use shitateya_core::features::audio_dsp::application::ports::{
    AudioProcessRequest, AudioProcessorPort,
};

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct DirGuard(PathBuf);

impl Drop for DirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn create_isolated_test_dir(tag: &str) -> DirGuard {
    let pid = std::process::id();
    for _ in 0..100 {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shitateya_test_937_{tag}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return DirGuard(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => panic!("failed to create test dir {}: {err}", dir.display()),
        }
    }
    panic!("exhausted isolated test dir attempts");
}

fn make_sine_wav(sample_rate: u32, sample_count: usize, freq_hz: f64) -> Vec<u8> {
    let data_bytes = (sample_count * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..sample_count {
        let t = i as f64 / f64::from(sample_rate);
        let sample = (16_000.0 * (2.0 * std::f64::consts::PI * freq_hz * t).sin()).round() as i16;
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

fn list_tmp_files(dir: &Path, marker: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in fs::read_dir(dir).expect("read dir").flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.contains(marker) {
            found.push(name);
        }
    }
    found.sort();
    found
}

#[test]
fn audio_dsp_process_rejects_corrupt_input_avoids_collisions_and_preserves_existing_937() {
    if !FfmpegAudioProcessor::is_ffmpeg_available() {
        eprintln!("SKIP: ffmpeg not available");
        return;
    }

    let processor = FfmpegAudioProcessor;
    let ws = create_isolated_test_dir("ws");
    let pid = std::process::id();

    // 1. 途中欠損した WAV での上書き加工はエラー停止し既存音声を1バイトも変更せず残骸ゼロ
    let truncated_wav = ws.0.join("truncated.wav");
    let full_wav = make_sine_wav(16_000, 8_000, 440.0);
    fs::write(&truncated_wav, &full_wav[..400]).expect("write truncated wav");

    let out_fail_dir = ws.0.join("out_fail");
    fs::create_dir_all(&out_fail_dir).expect("create out_fail");
    let existing_audio = out_fail_dir.join("existing.wav");
    let original_bytes = b"VALID_PREVIOUS_AUDIO_CONTENT";
    fs::write(&existing_audio, original_bytes).expect("write existing audio");

    let fail_res = processor.process_audio(&AudioProcessRequest {
        input_path: truncated_wav.to_string_lossy().into_owned(),
        output_path: existing_audio.to_string_lossy().into_owned(),
        filter_chain: None,
        sample_rate_hz: 16_000,
    });
    assert!(
        fail_res.is_err(),
        "truncated WAV input must fail instead of silently succeeding"
    );
    assert_eq!(
        fs::read(&existing_audio).expect("read existing audio after failure"),
        original_bytes,
        "existing valid audio must remain byte-for-byte intact when processing fails"
    );
    assert!(
        list_tmp_files(&out_fail_dir, ".shitateya-tmp-").is_empty(),
        "no partial temporary output files may remain after failure"
    );

    // 2. 出力フォルダ内に候補と同名の一時ファイルが既にあっても上書き・削除せず別名で完了
    let good_wav = ws.0.join("good.wav");
    fs::write(&good_wav, &full_wav).expect("write good wav");

    let out_collision_dir = ws.0.join("out_collision");
    fs::create_dir_all(&out_collision_dir).expect("create out_collision");
    let collision_output = out_collision_dir.join("processed.wav");
    let foreign_bytes = b"FOREIGN_AUDIO_TEMP_CONTENT";
    let mut precreated_tmps = Vec::new();
    for seq in 0..=5u64 {
        let name = format!(".processed.wav.shitateya-tmp-{pid}-{seq}.wav");
        fs::write(out_collision_dir.join(&name), foreign_bytes).expect("write foreign tmp");
        precreated_tmps.push(name);
    }
    precreated_tmps.sort();

    processor
        .process_audio(&AudioProcessRequest {
            input_path: good_wav.to_string_lossy().into_owned(),
            output_path: collision_output.to_string_lossy().into_owned(),
            filter_chain: Some("volume=0.5".to_string()),
            sample_rate_hz: 16_000,
        })
        .expect("process with pre-existing sibling temp files must succeed");
    let processed_report = processor
        .analyze_audio(&collision_output.to_string_lossy(), None)
        .expect("analyze processed wav");
    assert!(processed_report.duration_sec > 0.3);
    assert_eq!(
        list_tmp_files(&out_collision_dir, ".shitateya-tmp-"),
        precreated_tmps,
        "only pre-existing foreign temp files should remain"
    );
    for name in &precreated_tmps {
        assert_eq!(
            fs::read(out_collision_dir.join(name)).expect("read foreign tmp"),
            foreign_bytes,
            "pre-existing foreign temp file {name} must remain untouched"
        );
    }

    // 3. 入力元と出力先に同一ファイルを指定した場合は拒否し元ファイルを無傷保持（残骸ゼロ）
    let same_dir = ws.0.join("same");
    fs::create_dir_all(&same_dir).expect("create same dir");
    let same_wav = same_dir.join("source.wav");
    fs::write(&same_wav, &full_wav).expect("write same wav");
    let same_res = processor.process_audio(&AudioProcessRequest {
        input_path: same_wav.to_string_lossy().into_owned(),
        output_path: same_wav.to_string_lossy().into_owned(),
        filter_chain: Some("volume=0.2".to_string()),
        sample_rate_hz: 16_000,
    });
    assert!(
        same_res.is_err(),
        "process_audio must reject identical input and output paths"
    );
    assert_eq!(
        fs::read(&same_wav).expect("read same wav after rejection"),
        full_wav,
        "source audio must remain byte-for-byte unchanged when same path is rejected"
    );
    assert!(
        list_tmp_files(&same_dir, ".shitateya-tmp-").is_empty(),
        "same-path rejection must not leave temp files"
    );

    // 4. 正常な WAV および FLAC 形式への加工・書き出しが成功し余計な一時ファイルが残らない
    let out_happy_dir = ws.0.join("out_happy");
    fs::create_dir_all(&out_happy_dir).expect("create out_happy");
    let happy_wav = out_happy_dir.join("happy.wav");
    processor
        .process_audio(&AudioProcessRequest {
            input_path: good_wav.to_string_lossy().into_owned(),
            output_path: happy_wav.to_string_lossy().into_owned(),
            filter_chain: Some("volume=0.8".to_string()),
            sample_rate_hz: 16_000,
        })
        .expect("happy wav export");
    let wav_report = processor
        .analyze_audio(&happy_wav.to_string_lossy(), None)
        .expect("analyze happy wav");
    assert!(wav_report.duration_sec > 0.3);

    let happy_flac = out_happy_dir.join("happy.flac");
    processor
        .process_audio(&AudioProcessRequest {
            input_path: good_wav.to_string_lossy().into_owned(),
            output_path: happy_flac.to_string_lossy().into_owned(),
            filter_chain: None,
            sample_rate_hz: 16_000,
        })
        .expect("happy flac export");
    let flac_bytes = fs::read(&happy_flac).expect("read happy flac");
    assert!(flac_bytes.len() > 16);
    assert_eq!(&flac_bytes[0..4], b"fLaC");
    assert!(
        list_tmp_files(&out_happy_dir, ".shitateya-tmp-").is_empty(),
        "happy exports must leave no temporary output files"
    );
}
