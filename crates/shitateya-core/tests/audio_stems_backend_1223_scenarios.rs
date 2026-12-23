use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use shitateya_core::features::audio_dsp::adapters::FsStemExportPort;
use shitateya_core::features::audio_dsp::application::flows::{
    PendingStemArtifact, StemBatchExportRequest, StemExportFlow, StemExportIoPort,
};
use shitateya_core::features::audio_dsp::domain::{
    apply_lufs_and_true_peak_limiter, check_pcm_buffer_budget, check_riff_wav_byte_limit,
    classify_track_role, decode_wav_pcm, encode_wav_pcm, evaluate_ducking_gain,
    measure_stereo_loudness, measure_true_peak_4x_linear, redact_local_paths,
    render_checksheet_csv, render_checksheet_json, render_checksheet_markdown,
    resolve_and_validate_filenames, sanitize_csv_cell, sanitize_markdown_cell,
    validate_safe_filename, AudioDspChain, EqBand, ParametricEq6Band, StemBitDepth,
    StemCheckSheetFormat, StemClipInput, StemDuckingMode, StemDuckingWindow, StemExportConfig,
    StemPresetId, StemRole, StemSoloPolicy, StemTrackInput, StereoPcmBuffer,
    DEFAULT_STEM_SAMPLE_RATE_HZ, RIFF_MAX_DATA_BYTES,
};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(tag: &str) -> Self {
        let pid = std::process::id();
        for _ in 0..100 {
            let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("shitateya_stems_1223_{tag}_{pid}_{seq}"));
            match fs::create_dir(&dir) {
                Ok(()) => return Self(dir),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => panic!("failed to create temp dir: {err}"),
            }
        }
        panic!("exhausted temp dir attempts");
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn sine_stereo(sample_rate: u32, frames: usize, freq_hz: f64, amp: f32) -> StereoPcmBuffer {
    let mut samples = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / f64::from(sample_rate);
        let v = (f64::from(amp) * (2.0 * std::f64::consts::PI * freq_hz * t).sin()) as f32;
        samples.push(v);
        samples.push(v);
    }
    StereoPcmBuffer {
        sample_rate_hz: sample_rate,
        samples,
    }
}

fn sine_stereo_antiphase(sample_rate: u32, frames: usize, freq_hz: f64, amp: f32) -> Vec<f32> {
    let mut samples = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / f64::from(sample_rate);
        let v = (f64::from(amp) * (2.0 * std::f64::consts::PI * freq_hz * t).sin()) as f32;
        samples.push(v);
        samples.push(-v);
    }
    samples
}

fn make_wav_with_junk_and_float(
    sample_rate: u32,
    channels: u16,
    bits_per_sample: u16,
    format_tag: u16,
    raw_frames: &[f32],
    extensible: bool,
) -> Vec<u8> {
    let bytes_per_sample = (bits_per_sample / 8) as usize;
    let block_align = channels * (bits_per_sample / 8);
    let byte_rate = sample_rate * u32::from(block_align);

    let mut fmt_payload = Vec::new();
    let tag = if extensible { 0xFFFE } else { format_tag };
    fmt_payload.extend_from_slice(&tag.to_le_bytes());
    fmt_payload.extend_from_slice(&channels.to_le_bytes());
    fmt_payload.extend_from_slice(&sample_rate.to_le_bytes());
    fmt_payload.extend_from_slice(&byte_rate.to_le_bytes());
    fmt_payload.extend_from_slice(&block_align.to_le_bytes());
    fmt_payload.extend_from_slice(&bits_per_sample.to_le_bytes());
    if extensible {
        fmt_payload.extend_from_slice(&22_u16.to_le_bytes()); // cbSize
        fmt_payload.extend_from_slice(&bits_per_sample.to_le_bytes()); // validBits
        fmt_payload.extend_from_slice(&3_u32.to_le_bytes()); // dwChannelMask
        let guid: [u8; 16] = if format_tag == 3 {
            [
                0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38,
                0x9b, 0x71,
            ]
        } else {
            [
                0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38,
                0x9b, 0x71,
            ]
        };
        fmt_payload.extend_from_slice(&guid);
    }

    let mut data_payload = Vec::with_capacity(raw_frames.len() * bytes_per_sample);
    for &s in raw_frames {
        match (format_tag, bits_per_sample) {
            (1, 16) => {
                let q = (s.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
                data_payload.extend_from_slice(&q.to_le_bytes());
            }
            (1, 24) => {
                let q = (s.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32;
                data_payload.extend_from_slice(&q.to_le_bytes()[..3]);
            }
            (3, 32) => {
                data_payload.extend_from_slice(&s.to_le_bytes());
            }
            _ => panic!("unsupported test format"),
        }
    }

    // Odd-length JUNK chunk to test RIFF even-byte padding skip.
    let junk_payload = b"12345"; // length 5 (odd -> 1 pad byte)

    let mut body = Vec::new();
    body.extend_from_slice(b"WAVE");
    body.extend_from_slice(b"JUNK");
    body.extend_from_slice(&(junk_payload.len() as u32).to_le_bytes());
    body.extend_from_slice(junk_payload);
    body.push(0); // padding byte
    body.extend_from_slice(b"fmt ");
    body.extend_from_slice(&(fmt_payload.len() as u32).to_le_bytes());
    body.extend_from_slice(&fmt_payload);
    body.extend_from_slice(b"data");
    body.extend_from_slice(&(data_payload.len() as u32).to_le_bytes());
    body.extend_from_slice(&data_payload);

    let mut wav = Vec::with_capacity(8 + body.len());
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(body.len() as u32).to_le_bytes());
    wav.extend_from_slice(&body);
    wav
}

fn list_temp_files(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .expect("read dir")
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if name.contains("shitateya-tmp") {
                Some(name)
            } else {
                None
            }
        })
        .collect()
}

fn write_wav(path: &Path, buf: &StereoPcmBuffer, bit_depth: StemBitDepth) {
    let bytes = encode_wav_pcm(&buf.samples, buf.sample_rate_hz, bit_depth).expect("encode wav");
    fs::write(path, bytes).expect("write wav");
}

#[test]
fn scenario_1_wav_decoding_classification_and_dsp_chain_guard() {
    // Unknown odd-length JUNK chunk + mono 24-bit PCM dual-mono expansion (L = R = x).
    let mono_vals = vec![0.0_f32, 0.5, -0.5, 1.0, -1.0];
    let wav24_mono = make_wav_with_junk_and_float(44_100, 1, 24, 1, &mono_vals, false);
    let dec_mono = decode_wav_pcm(&wav24_mono, 16 * 1024 * 1024).expect("decode mono 24-bit");
    assert_eq!(dec_mono.sample_rate_hz, 44_100);
    assert_eq!(dec_mono.frames(), mono_vals.len());
    for (i, &expected) in mono_vals.iter().enumerate() {
        let l = dec_mono.samples[i * 2];
        let r = dec_mono.samples[i * 2 + 1];
        assert!((l - r).abs() <= 1e-7, "mono must expand as L=R=x");
        assert!((l - expected).abs() <= 1e-5, "24-bit decode mismatch");
    }

    // WAVE_FORMAT_EXTENSIBLE IEEE Float 32-bit stereo decode.
    let stereo_f32 = vec![0.25_f32, -0.25, 0.5, -0.75];
    let wav_ext = make_wav_with_junk_and_float(48_000, 2, 32, 3, &stereo_f32, true);
    let dec_ext = decode_wav_pcm(&wav_ext, 16 * 1024 * 1024).expect("decode extensible float");
    assert_eq!(dec_ext.samples, stereo_f32);

    // Reject 3-channel WAV, truncated data, non-finite float, and unsupported .mp3 path.
    let wav_3ch = make_wav_with_junk_and_float(48_000, 3, 16, 1, &[0.1, 0.2, 0.3], false);
    assert!(decode_wav_pcm(&wav_3ch, 16 * 1024 * 1024).is_err());

    let wav_nan = make_wav_with_junk_and_float(48_000, 2, 32, 3, &[f32::NAN, 0.0], false);
    assert!(decode_wav_pcm(&wav_nan, 16 * 1024 * 1024).is_err());

    let mut wav_trunc = wav_ext.clone();
    wav_trunc.pop();
    assert!(decode_wav_pcm(&wav_trunc, 16 * 1024 * 1024).is_err());

    let dir = TempDirGuard::new("ext");
    let mp3_path = dir.path().join("bad.mp3");
    fs::write(&mp3_path, b"not a wav").expect("write mp3");
    let io = FsStemExportPort;
    assert!(io.read_wav_file(&mp3_path, 16 * 1024 * 1024).is_err());

    // Fail-closed deterministic role classification.
    let ambig_track = StemTrackInput {
        track_id: "t_amb".to_string(),
        name: "VO_BGM_Main".to_string(),
        ..Default::default()
    };
    let cls_amb = classify_track_role(&ambig_track).expect("classify ambig");
    assert_eq!(cls_amb.role, StemRole::Dialogue);
    assert!(cls_amb.ambiguous_match);
    assert!(!cls_amb.warnings.is_empty());

    let ambig_ja = StemTrackInput {
        track_id: "t_amb_ja".to_string(),
        name: "SE+ナレーション".to_string(),
        ..Default::default()
    };
    let cls_ja = classify_track_role(&ambig_ja).expect("classify ja ambig");
    assert_eq!(cls_ja.role, StemRole::Dialogue);
    assert!(cls_ja.ambiguous_match);

    let unknown_track = StemTrackInput {
        track_id: "t_unk".to_string(),
        name: "Track 1".to_string(),
        ..Default::default()
    };
    let cls_unk = classify_track_role(&unknown_track).expect("classify unknown");
    assert_eq!(cls_unk.role, StemRole::Dialogue);
    assert!(cls_unk.fallback_unclassified);

    let manual_override = StemTrackInput {
        track_id: "t_ov".to_string(),
        name: "Track 99".to_string(),
        role_override: Some(StemRole::Bgm),
        ..Default::default()
    };
    let cls_ov = classify_track_role(&manual_override).expect("classify override");
    assert_eq!(cls_ov.role, StemRole::Bgm);
    assert!(cls_ov.manual_override);
    assert!(!cls_ov.fallback_unclassified);

    // Reject active AudioDspChain (no silent bypass) and sample-rate mismatch.
    let active_chain = AudioDspChain {
        eq: ParametricEq6Band {
            enabled: true,
            bands: [
                EqBand::high_pass(100.0, 0.707, true),
                EqBand::low_shelf(120.0, 0.0, 0.707, true),
                EqBand::peak(400.0, 0.0, 1.0, true),
                EqBand::peak(1_500.0, 0.0, 1.0, true),
                EqBand::peak(4_500.0, 0.0, 1.0, true),
                EqBand::high_shelf(10_000.0, 0.0, 0.707, true),
            ],
        },
        ..Default::default()
    };
    let out_dir = TempDirGuard::new("dsp_reject");
    let flow = StemExportFlow::new(&io);
    let mut inline = HashMap::new();
    inline.insert(
        "c1".to_string(),
        sine_stereo(DEFAULT_STEM_SAMPLE_RATE_HZ, 24_000, 1_000.0, 0.2),
    );
    let req_active = StemBatchExportRequest {
        config: StemExportConfig {
            roles: vec![StemRole::Dialogue],
            limiter_enabled: false,
            ..Default::default()
        },
        tracks: vec![StemTrackInput {
            track_id: "t1".to_string(),
            name: "Dialogue".to_string(),
            dsp_chain: Some(active_chain),
            clips: vec![StemClipInput {
                clip_id: "c1".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        }],
        output_dir: out_dir.path().to_path_buf(),
        inline_pcm_by_clip_id: inline.clone(),
    };
    assert!(flow.export_batch(&req_active).is_err());

    // Sample-rate mismatch on bypassed chain must also fail.
    let mismatch_chain = AudioDspChain {
        enabled: false,
        sample_rate_hz: 44_100,
        ..Default::default()
    };
    let req_mismatch = StemBatchExportRequest {
        config: StemExportConfig {
            roles: vec![StemRole::Dialogue],
            limiter_enabled: false,
            ..Default::default()
        },
        tracks: vec![StemTrackInput {
            track_id: "t1".to_string(),
            name: "Dialogue".to_string(),
            dsp_chain: Some(mismatch_chain),
            clips: vec![StemClipInput {
                clip_id: "c1".to_string(),
                ..Default::default()
            }],
            ..Default::default()
        }],
        output_dir: out_dir.path().to_path_buf(),
        inline_pcm_by_clip_id: inline,
    };
    assert!(flow.export_batch(&req_mismatch).is_err());
}

#[test]
fn scenario_2_real_wav_isolation_linear_sum_me_invariance_and_ducking() {
    let in_dir = TempDirGuard::new("mix_in");
    let out_a = TempDirGuard::new("mix_out_a");
    let out_b = TempDirGuard::new("mix_out_b");

    let sr = 48_000_u32;
    let frames = 48_000_usize; // 1.0 sec

    let dlg_wav_1 = in_dir.path().join("dlg1.wav");
    let dlg_wav_2 = in_dir.path().join("dlg2.wav");
    let bgm_wav = in_dir.path().join("bgm.wav");
    let sfx_wav = in_dir.path().join("sfx.wav");
    let amb_wav = in_dir.path().join("amb.wav");

    write_wav(
        &dlg_wav_1,
        &sine_stereo(sr, frames, 440.0, 0.25),
        StemBitDepth::Pcm24,
    );
    write_wav(
        &dlg_wav_2,
        &sine_stereo(sr, frames, 880.0, 0.35),
        StemBitDepth::Pcm24,
    );
    // BGM written at 44.1 kHz to verify real linear resampling to 48 kHz.
    write_wav(
        &bgm_wav,
        &sine_stereo(44_100, 44_100, 220.0, 0.15),
        StemBitDepth::Pcm16,
    );
    write_wav(
        &sfx_wav,
        &sine_stereo(sr, frames, 1_200.0, 0.12),
        StemBitDepth::Pcm24,
    );
    write_wav(
        &amb_wav,
        &sine_stereo(sr, frames, 160.0, 0.08),
        StemBitDepth::Pcm24,
    );

    let io = FsStemExportPort;
    let flow = StemExportFlow::new(&io);

    let make_req = |out_path: &Path, dlg_path: &Path, include_dlg: bool| {
        let mut tracks = vec![
            StemTrackInput {
                track_id: "bgm".to_string(),
                name: "BGM Main".to_string(),
                clips: vec![StemClipInput {
                    clip_id: "c_bgm".to_string(),
                    source_path: Some(bgm_wav.to_string_lossy().to_string()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            StemTrackInput {
                track_id: "sfx".to_string(),
                name: "SFX Impact".to_string(),
                clips: vec![StemClipInput {
                    clip_id: "c_sfx".to_string(),
                    source_path: Some(sfx_wav.to_string_lossy().to_string()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            StemTrackInput {
                track_id: "amb".to_string(),
                name: "環境音".to_string(),
                clips: vec![StemClipInput {
                    clip_id: "c_amb".to_string(),
                    source_path: Some(amb_wav.to_string_lossy().to_string()),
                    ..Default::default()
                }],
                ..Default::default()
            },
        ];
        if include_dlg {
            tracks.push(StemTrackInput {
                track_id: "dlg".to_string(),
                name: "ナレーション".to_string(),
                solo: true, // Default IgnoreSolo must keep ALL stems active.
                clips: vec![StemClipInput {
                    clip_id: "c_dlg".to_string(),
                    source_path: Some(dlg_path.to_string_lossy().to_string()),
                    ..Default::default()
                }],
                ..Default::default()
            });
            // Muted+solo track must remain excluded even under RespectSolo.
            tracks.push(StemTrackInput {
                track_id: "muted_solo".to_string(),
                name: "Dialogue Muted".to_string(),
                muted: true,
                solo: true,
                clips: vec![StemClipInput {
                    clip_id: "c_muted".to_string(),
                    source_path: Some(dlg_wav_2.to_string_lossy().to_string()),
                    ..Default::default()
                }],
                ..Default::default()
            });
        }

        StemBatchExportRequest {
            config: StemExportConfig {
                project_name: "cm_ep01".to_string(),
                sample_rate_hz: sr,
                bit_depth: StemBitDepth::Pcm24,
                roles: StemRole::ALL.to_vec(),
                solo_policy: StemSoloPolicy::IgnoreSolo,
                ducking_mode: StemDuckingMode::PostDucking,
                keep_ducking_when_dialogue_excluded: true,
                ducking_windows: vec![
                    StemDuckingWindow {
                        start_ms: 200,
                        end_ms: 600,
                        attack_ms: 20,
                        release_ms: 20,
                        attenuation_db: -6.0,
                    },
                    // Overlapping window must take min(gain), NOT double attenuate.
                    StemDuckingWindow {
                        start_ms: 300,
                        end_ms: 500,
                        attack_ms: 10,
                        release_ms: 10,
                        attenuation_db: -12.0,
                    },
                ],
                normalize_enabled: false,
                limiter_enabled: false,
                ..Default::default()
            },
            tracks,
            output_dir: out_path.to_path_buf(),
            inline_pcm_by_clip_id: HashMap::new(),
        }
    };

    // Verify overlapping ducking windows use min(gain) (-12 dB), never -18 dB.
    let duck_gain = evaluate_ducking_gain(
        &[
            StemDuckingWindow {
                start_ms: 200,
                end_ms: 600,
                attack_ms: 20,
                release_ms: 20,
                attenuation_db: -6.0,
            },
            StemDuckingWindow {
                start_ms: 300,
                end_ms: 500,
                attack_ms: 10,
                release_ms: 10,
                attenuation_db: -12.0,
            },
        ],
        400.0,
    );
    let expected_12db = 10.0_f64.powf(-12.0 / 20.0);
    assert!(
        (duck_gain - expected_12db).abs() <= 1e-6,
        "overlapping ducking must take min(gain)={expected_12db}, got {duck_gain}"
    );

    let res_a = flow
        .export_batch(&make_req(out_a.path(), &dlg_wav_1, true))
        .expect("export A");
    let res_b = flow
        .export_batch(&make_req(out_b.path(), &dlg_wav_2, true))
        .expect("export B");

    assert!(res_a.checksheet.overall_pass);
    assert!(res_b.checksheet.overall_pass);
    assert!(
        res_a
            .checksheet
            .global_warnings
            .iter()
            .any(|w| w.contains("solo_conflict_ignored")),
        "solo conflict warning expected under default IgnoreSolo"
    );
    for stem in &res_a.checksheet.stems {
        assert_eq!(stem.leakage_max_abs, 0.0, "leakage must be strictly 0.0");
    }
    assert!(
        res_a.checksheet.full_mix_linear_sum_diff.unwrap() <= 1e-5,
        "full_mix must match linear sum of 4 stems"
    );
    assert!(
        res_a.checksheet.me_mix_linear_sum_diff.unwrap() <= 1e-5,
        "me_mix must match linear sum of bgm+sfx+ambience"
    );

    // Independent M&E invariance: swapping dialogue WAV content must leave me_mix WAV bytes identical.
    let me_a = fs::read(out_a.path().join("cm_ep01_me_mix_48000hz_24bit.wav")).unwrap();
    let me_b = fs::read(out_b.path().join("cm_ep01_me_mix_48000hz_24bit.wav")).unwrap();
    assert_eq!(
        me_a, me_b,
        "M&E mix must be byte-identical regardless of non-zero dialogue content"
    );

    // Verify full_mix quantized sum matches 4 individual stems within tight tolerance.
    let dec_dlg = decode_wav_pcm(
        &fs::read(out_a.path().join("cm_ep01_dialogue_48000hz_24bit.wav")).unwrap(),
        16 * 1024 * 1024,
    )
    .unwrap();
    let dec_bgm = decode_wav_pcm(
        &fs::read(out_a.path().join("cm_ep01_bgm_48000hz_24bit.wav")).unwrap(),
        16 * 1024 * 1024,
    )
    .unwrap();
    let dec_sfx = decode_wav_pcm(
        &fs::read(out_a.path().join("cm_ep01_sfx_48000hz_24bit.wav")).unwrap(),
        16 * 1024 * 1024,
    )
    .unwrap();
    let dec_amb = decode_wav_pcm(
        &fs::read(out_a.path().join("cm_ep01_ambience_48000hz_24bit.wav")).unwrap(),
        16 * 1024 * 1024,
    )
    .unwrap();
    let dec_full = decode_wav_pcm(
        &fs::read(out_a.path().join("cm_ep01_full_mix_48000hz_24bit.wav")).unwrap(),
        16 * 1024 * 1024,
    )
    .unwrap();

    for i in 0..dec_full.samples.len() {
        let sum = dec_dlg.samples[i] + dec_bgm.samples[i] + dec_sfx.samples[i] + dec_amb.samples[i];
        assert!(
            (dec_full.samples[i] - sum).abs() <= 1e-5,
            "full_mix parity mismatch at {i}"
        );
    }

    // RespectSolo with only dialogue soloed produces empty_after_solo failure on bgm.
    let out_solo = TempDirGuard::new("mix_solo");
    let mut solo_req = make_req(out_solo.path(), &dlg_wav_1, true);
    solo_req.config.solo_policy = StemSoloPolicy::RespectSolo;
    solo_req.config.roles = vec![StemRole::Dialogue, StemRole::Bgm];
    let res_solo = flow.export_batch(&solo_req).expect("respect solo export");
    assert!(!res_solo.checksheet.overall_pass);
    let bgm_report = res_solo
        .checksheet
        .stems
        .iter()
        .find(|s| s.role == StemRole::Bgm)
        .unwrap();
    assert!(bgm_report
        .failure_reasons
        .iter()
        .any(|r| r == "empty_after_solo"));
}

#[test]
fn scenario_3_lufs_antiphase_multirate_4x_dbtp_limiter_and_short_sfx() {
    // Anti-phase stereo (L = -R) must match in-phase stereo LUFS without cancellation.
    let sr = 48_000_u32;
    let frames = 48_000_usize;
    let in_phase = sine_stereo(sr, frames, 1_000.0, 0.1);
    let anti_phase = sine_stereo_antiphase(sr, frames, 1_000.0, 0.1);
    let m_in = measure_stereo_loudness(&in_phase.samples, sr).expect("measure in-phase");
    let m_anti = measure_stereo_loudness(&anti_phase, sr).expect("measure anti-phase");
    assert!(!m_anti.is_silent);
    let diff = (m_in.integrated_lufs.unwrap() - m_anti.integrated_lufs.unwrap()).abs();
    assert!(
        diff <= 1e-5,
        "anti-phase LUFS must match in-phase: diff={diff}"
    );

    // Sample-rate adaptive K-weighting must agree closely across 44.1 / 48 / 96 kHz.
    let lufs_44 =
        measure_stereo_loudness(&sine_stereo(44_100, 44_100, 1_000.0, 0.1).samples, 44_100)
            .unwrap()
            .integrated_lufs
            .unwrap();
    let lufs_48 = m_in.integrated_lufs.unwrap();
    let lufs_96 =
        measure_stereo_loudness(&sine_stereo(96_000, 96_000, 1_000.0, 0.1).samples, 96_000)
            .unwrap()
            .integrated_lufs
            .unwrap();
    assert!((lufs_44 - lufs_48).abs() <= 0.15, "44.1k vs 48k LUFS drift");
    assert!((lufs_96 - lufs_48).abs() <= 0.15, "96k vs 48k LUFS drift");

    // 4x oversampling detects inter-sample peak > sample peak on phase-shifted fs/4 sine.
    let isp_frames = 256usize;
    let mut isp_samples = Vec::with_capacity(isp_frames * 2);
    for i in 0..isp_frames {
        let phase = std::f64::consts::FRAC_PI_4 + i as f64 * std::f64::consts::FRAC_PI_2;
        let v = (0.9 * phase.sin()) as f32;
        isp_samples.push(v);
        isp_samples.push(v);
    }
    let sample_peak = isp_samples
        .iter()
        .fold(0.0_f64, |acc, &s| acc.max(f64::from(s).abs()));
    let tp_4x = measure_true_peak_4x_linear(&isp_samples).expect("4x true peak");
    assert!(
        tp_4x > sample_peak + 0.15,
        "4x true peak ({tp_4x}) must exceed sample peak ({sample_peak})"
    );

    // Normalize + strict true-peak ceiling limiter on 16-bit WebStreaming preset (-14 LUFS / -1.0 dBTP).
    let mut hot = sine_stereo(sr, frames, 1_000.0, 0.05).samples;
    apply_lufs_and_true_peak_limiter(&mut hot, sr, true, -14.0, true, -1.0, StemBitDepth::Pcm16)
        .expect("normalize + limit");
    assert!(hot
        .iter()
        .all(|s| s.is_finite() && s.to_bits() != (-0.0_f32).to_bits()));
    let wav16 = encode_wav_pcm(&hot, sr, StemBitDepth::Pcm16).expect("encode 16-bit");
    let rb16 = decode_wav_pcm(&wav16, 16 * 1024 * 1024).expect("decode back 16-bit");
    let post = measure_stereo_loudness(&rb16.samples, sr).expect("measure post-quant");
    assert!(
        post.true_peak_dbtp.unwrap() <= -1.0,
        "post-quant 16-bit dBTP ({:?}) must be <= -1.0",
        post.true_peak_dbtp
    );

    // Broadcast preset smoke check via flow + short SFX (< 400 ms) ungated distinction.
    let short_sfx = sine_stereo(sr, 7_200, 1_500.0, 0.3); // 150 ms
    let m_short = measure_stereo_loudness(&short_sfx.samples, sr).unwrap();
    assert!(!m_short.is_silent);
    assert!(m_short.is_short_ungated);
    assert!(m_short.integrated_lufs.is_none());
    assert!(m_short.ungated_k_rms_db.is_some());

    let out_preset = TempDirGuard::new("preset_me");
    let io = FsStemExportPort;
    let flow = StemExportFlow::new(&io);
    let mut inline = HashMap::new();
    inline.insert("c_sfx".to_string(), short_sfx);
    let mut cfg = StemExportConfig::from_preset("short_fx", StemPresetId::MeInternational);
    cfg.roles = vec![StemRole::Sfx];
    let res = flow
        .export_batch(&StemBatchExportRequest {
            config: cfg,
            tracks: vec![StemTrackInput {
                track_id: "sfx".to_string(),
                name: "SFX".to_string(),
                clips: vec![StemClipInput {
                    clip_id: "c_sfx".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            output_dir: out_preset.path().to_path_buf(),
            inline_pcm_by_clip_id: inline,
        })
        .expect("short sfx export");
    let r = &res.checksheet.stems[0];
    assert!(!r.is_silent);
    assert!(r.is_short_ungated);
    assert!(r
        .warnings
        .iter()
        .any(|w| w.contains("short_signal_ungated")));
    assert!(r.ceiling_pass);
    assert!(r.post_quant_true_peak_dbtp.unwrap() <= -2.0);
}

#[test]
fn scenario_4_and_5_wav_boundaries_checksheet_security_collisions_and_rollback() {
    // 16-bit & 24-bit extreme sample clamping without wraparound.
    let extremes = vec![-1.5_f32, -1.0, -0.0, 0.0, 1.0, 1.5];
    for depth in [StemBitDepth::Pcm16, StemBitDepth::Pcm24] {
        let wav = encode_wav_pcm(&extremes, 48_000, depth).expect("encode extremes");
        let dec = decode_wav_pcm(&wav, 16 * 1024 * 1024).expect("decode extremes");
        assert!((dec.samples[0] + 1.0).abs() <= 1e-4);
        assert!((dec.samples[1] + 1.0).abs() <= 1e-4);
        assert_eq!(dec.samples[2], 0.0);
        assert_eq!(dec.samples[2].to_bits(), 0.0_f32.to_bits());
        assert!((dec.samples[4] - 1.0).abs() <= 1e-4);
        assert!((dec.samples[5] - 1.0).abs() <= 1e-4);
    }

    // 4 GiB RIFF pre-allocation limit & memory budget rejection.
    let huge_frames = (RIFF_MAX_DATA_BYTES / 6) + 1;
    assert!(check_riff_wav_byte_limit(huge_frames, 2, StemBitDepth::Pcm24).is_err());
    assert!(check_riff_wav_byte_limit(0, 2, StemBitDepth::Pcm16).is_err());
    assert!(check_pcm_buffer_budget(1_000, 100).is_err());

    // Filename traversal, control chars, Windows reserved names, and collision rejection.
    assert!(validate_safe_filename("../evil.wav").is_err());
    assert!(validate_safe_filename("sub/file.wav").is_err());
    assert!(validate_safe_filename("CON.wav").is_err());
    assert!(validate_safe_filename("nul.json").is_err());

    let dup_cfg = StemExportConfig {
        filename_template: "{project}_SAME.wav".to_string(),
        ..Default::default()
    };
    assert!(resolve_and_validate_filenames(&dup_cfg).is_err());

    let fullwidth_dup = StemExportConfig {
        roles: vec![StemRole::Dialogue],
        filename_template: "Ａ.wav".to_string(),
        checksheet_base_name: "a".to_string(),
        checksheet_formats: vec![StemCheckSheetFormat::Json],
        ..Default::default()
    };
    // Different extension (.wav vs .json) is OK.
    assert!(resolve_and_validate_filenames(&fullwidth_dup).is_ok());

    // Check-sheet sanitization: CSV formula injection, Markdown XSS/scheme, absolute path redaction.
    assert!(sanitize_csv_cell("=SUM(A1)").starts_with("'=SUM"));
    assert!(sanitize_csv_cell(" =SUM(A1)").starts_with("' =SUM"));
    assert!(sanitize_csv_cell("\u{3000}＝1+1").starts_with("'\u{3000}＝"));
    assert!(sanitize_csv_cell("\n+cmd").contains("'\n+cmd"));
    let md_safe = sanitize_markdown_cell("ok|pipe\n<script>j a v a s c r i p t :alert(1)</script>");
    assert!(!md_safe.contains('\n'));
    assert!(!md_safe.contains("<script>"));
    assert!(md_safe.contains("[blocked-scheme]"));
    assert!(!md_safe.contains("&#58;"));
    for obfuscated in [
        "[click](javascript&#58;alert(1))",
        "[click](javascript&#x3a;alert(1))",
        "[click](javascript&colon;alert(1))",
        "[click](data&#58;text/html,<svg/onload=alert(1)>)",
        "[click](vbscript：msgbox(1))",
    ] {
        let safe = sanitize_markdown_cell(obfuscated);
        assert!(
            safe.contains("[blocked-scheme]"),
            "scheme must be blocked for {obfuscated}: got {safe}"
        );
        assert!(
            !safe.contains("&#58;") && !safe.contains("&#x3a;") && !safe.contains("&colon;"),
            "colon entity must not survive in {safe}"
        );
    }

    let redacted = redact_local_paths(
        "err at /Users/alice/a.wav /users/bob/u.wav /volumes/SSD/v.wav /tmp/b.wav ~/c.wav C:\\dir\\d.wav \\\\srv\\s File:///etc/passwd file%3a%2F%2F%2Fx 警告（/Users/alice/w.wav）を確認",
    );
    assert!(!redacted.contains("/Users/"));
    assert!(!redacted.contains("/users/"));
    assert!(!redacted.contains("/volumes/"));
    assert!(!redacted.contains("/tmp/"));
    assert!(!redacted.contains("~/"));
    assert!(!redacted.contains("C:\\dir\\"));
    assert!(!redacted.contains("\\\\srv\\"));
    assert!(!redacted.contains("File:///"));
    assert!(!redacted.contains("file%3a%2F%2F"));
    assert!(
        redacted.contains("警告（[REDACTED_PATH]）を確認"),
        "Japanese prose around path must be preserved: got {redacted}"
    );

    // Silent stem produces RFC 8259 strict JSON (`null`, never `-inf`) and overall_pass = false.
    let dir_silent = TempDirGuard::new("silent");
    let io = FsStemExportPort;
    let flow = StemExportFlow::new(&io);
    let mut inline = HashMap::new();
    inline.insert(
        "c_zero".to_string(),
        StereoPcmBuffer {
            sample_rate_hz: 48_000,
            samples: vec![0.0_f32; 48_000 * 2],
        },
    );
    let silent_res = flow
        .export_batch(&StemBatchExportRequest {
            config: StemExportConfig {
                project_name: "proj_clean".to_string(),
                roles: vec![StemRole::Dialogue],
                ..Default::default()
            },
            tracks: vec![StemTrackInput {
                track_id: "t1".to_string(),
                name: "Track01 /Users/secret/path/raw.wav".to_string(),
                clips: vec![StemClipInput {
                    clip_id: "c_zero".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            output_dir: dir_silent.path().to_path_buf(),
            inline_pcm_by_clip_id: inline,
        })
        .expect("silent stem export completes with fail report");
    assert!(!silent_res.checksheet.overall_pass);
    let json = render_checksheet_json(&silent_res.checksheet).unwrap();
    assert!(!json.contains("-inf"));
    assert!(!json.contains("Infinity"));
    assert!(!json.contains("NaN"));
    assert!(!json.contains("/Users/"));
    let parsed: serde_json::Value = serde_json::from_str(&json).expect("valid RFC 8259 JSON");
    assert!(parsed["stems"][0]["post_quant_lufs"].is_null());

    let csv = render_checksheet_csv(&silent_res.checksheet);
    assert!(csv.starts_with('\u{FEFF}'));
    assert!(!csv.contains("/Users/"));
    assert!(
        csv.contains("unclassified_fallback"),
        "classification warning must appear in CSV"
    );

    let md = render_checksheet_markdown(&silent_res.checksheet);
    assert!(!md.contains("/Users/"));
    assert!(
        md.contains("## 分類警告") && md.contains("unclassified_fallback"),
        "classification warning section must appear in Markdown"
    );

    // Overwriting input WAV (direct & symlink/hardlink) must be rejected.
    let dir_sec = TempDirGuard::new("sec");
    let src_wav = dir_sec.path().join("proj_dialogue_48000hz_24bit.wav");
    write_wav(
        &src_wav,
        &sine_stereo(48_000, 24_000, 440.0, 0.2),
        StemBitDepth::Pcm24,
    );
    let same_req = StemBatchExportRequest {
        config: StemExportConfig {
            project_name: "proj".to_string(),
            roles: vec![StemRole::Dialogue],
            bit_depth: StemBitDepth::Pcm24,
            sample_rate_hz: 48_000,
            ..Default::default()
        },
        tracks: vec![StemTrackInput {
            track_id: "t1".to_string(),
            name: "Dialogue".to_string(),
            clips: vec![StemClipInput {
                clip_id: "c1".to_string(),
                source_path: Some(src_wav.to_string_lossy().to_string()),
                ..Default::default()
            }],
            ..Default::default()
        }],
        output_dir: dir_sec.path().to_path_buf(),
        inline_pcm_by_clip_id: HashMap::new(),
    };
    assert!(flow.export_batch(&same_req).is_err());

    // Symlink escaping output_dir, output_dir symlink itself, and hardlink overwrite must be rejected.
    #[cfg(unix)]
    {
        let outside = TempDirGuard::new("outside");
        let outside_file = outside.path().join("escape.wav");
        fs::write(&outside_file, b"keep").unwrap();
        let link_dir = TempDirGuard::new("linkdir");
        let link_target = link_dir.path().join("proj_dialogue_48000hz_24bit.wav");
        std::os::unix::fs::symlink(&outside_file, &link_target).unwrap();
        let res = io.validate_output_targets(
            link_dir.path(),
            &[],
            &["proj_dialogue_48000hz_24bit.wav".to_string()],
        );
        assert!(res.is_err());
        assert_eq!(fs::read(&outside_file).unwrap(), b"keep");

        // output_dir itself as a symlink (pointing to outside dir) must be rejected.
        let dir_parent = TempDirGuard::new("outlinkparent");
        let out_symlink = dir_parent.path().join("linked_out");
        std::os::unix::fs::symlink(outside.path(), &out_symlink).unwrap();
        assert!(io
            .validate_output_targets(&out_symlink, &[], &["safe.wav".to_string()])
            .is_err());

        // Broken symlink as output_dir must be rejected without creating anything.
        let broken_link = dir_parent.path().join("broken_out");
        std::os::unix::fs::symlink(outside.path().join("does_not_exist"), &broken_link).unwrap();
        assert!(io
            .validate_output_targets(&broken_link, &[], &["safe.wav".to_string()])
            .is_err());

        // Hardlink alias pointing to input WAV must be rejected as same-file overwrite.
        let hl_target = dir_sec.path().join("alias_dialogue.wav");
        fs::hard_link(&src_wav, &hl_target).unwrap();
        let hl_res = io.validate_output_targets(
            dir_sec.path(),
            std::slice::from_ref(&src_wav),
            &["alias_dialogue.wav".to_string()],
        );
        assert!(hl_res.is_err());
    }

    // Huge start_ms must fail pre-read budget check before touching missing WAV path.
    let dir_huge = TempDirGuard::new("huge_start");
    let huge_req = StemBatchExportRequest {
        config: StemExportConfig {
            project_name: "huge".to_string(),
            roles: vec![StemRole::Dialogue],
            max_buffer_bytes: 1024 * 1024,
            ..Default::default()
        },
        tracks: vec![StemTrackInput {
            track_id: "t1".to_string(),
            name: "Dialogue".to_string(),
            clips: vec![StemClipInput {
                clip_id: "c_huge".to_string(),
                source_path: Some(
                    dir_huge
                        .path()
                        .join("nonexistent.wav")
                        .to_string_lossy()
                        .to_string(),
                ),
                start_ms: 10_000_000_000,
                ..Default::default()
            }],
            ..Default::default()
        }],
        output_dir: dir_huge.path().join("never_created"),
        inline_pcm_by_clip_id: HashMap::new(),
    };
    let huge_err = flow
        .export_batch(&huge_req)
        .expect_err("huge start_ms must fail");
    assert!(
        !huge_err.to_string().contains("cannot read WAV"),
        "huge start_ms must be rejected BEFORE reading WAV: got {huge_err}"
    );
    assert!(
        !dir_huge.path().join("never_created").exists(),
        "failed pre-validation must not create output_dir"
    );

    // Fader cutoff boundary (-60.0 dB excludes track) & dialogue-excluded ducking auto-skip.
    let dir_cutoff = TempDirGuard::new("cutoff");
    let mut inline_cutoff = HashMap::new();
    inline_cutoff.insert(
        "c_dlg".to_string(),
        sine_stereo(48_000, 48_000, 440.0, 0.25),
    );
    inline_cutoff.insert(
        "c_bgm".to_string(),
        sine_stereo(48_000, 48_000, 220.0, 0.20),
    );
    let cutoff_res = flow
        .export_batch(&StemBatchExportRequest {
            config: StemExportConfig {
                project_name: "cut".to_string(),
                roles: vec![StemRole::Bgm],
                ducking_mode: StemDuckingMode::PostDucking,
                keep_ducking_when_dialogue_excluded: false,
                ducking_windows: vec![StemDuckingWindow {
                    start_ms: 100,
                    end_ms: 500,
                    attack_ms: 10,
                    release_ms: 10,
                    attenuation_db: -12.0,
                }],
                normalize_enabled: false,
                limiter_enabled: false,
                ..Default::default()
            },
            tracks: vec![
                StemTrackInput {
                    track_id: "dlg".to_string(),
                    name: "Dialogue".to_string(),
                    gain_db: -60.0, // exact cutoff boundary -> excluded
                    clips: vec![StemClipInput {
                        clip_id: "c_dlg".to_string(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
                StemTrackInput {
                    track_id: "bgm".to_string(),
                    name: "BGM".to_string(),
                    clips: vec![StemClipInput {
                        clip_id: "c_bgm".to_string(),
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            ],
            output_dir: dir_cutoff.path().to_path_buf(),
            inline_pcm_by_clip_id: inline_cutoff,
        })
        .expect("cutoff export");
    assert!(cutoff_res
        .checksheet
        .global_warnings
        .iter()
        .any(|w| w.contains("ducking_skipped_dialogue_excluded")));

    // High-crest impulse triggers ceiling limiter and causes lufs_pass == false when target cannot be reached.
    let dir_lufs_fail = TempDirGuard::new("lufs_fail");
    let mut crest_samples = vec![0.02_f32; 48_000 * 2];
    for f in (0..48_000).step_by(2_400) {
        crest_samples[f * 2] = 0.95;
        crest_samples[f * 2 + 1] = 0.95;
    }
    let mut inline_crest = HashMap::new();
    inline_crest.insert(
        "c_crest".to_string(),
        StereoPcmBuffer {
            sample_rate_hz: 48_000,
            samples: crest_samples,
        },
    );
    let crest_res = flow
        .export_batch(&StemBatchExportRequest {
            config: StemExportConfig {
                project_name: "crest".to_string(),
                roles: vec![StemRole::Sfx],
                normalize_enabled: true,
                target_lufs: -10.0,
                lufs_tolerance_db: 0.5,
                limiter_enabled: true,
                ceiling_dbtp: -3.0,
                ..Default::default()
            },
            tracks: vec![StemTrackInput {
                track_id: "sfx".to_string(),
                name: "SFX".to_string(),
                clips: vec![StemClipInput {
                    clip_id: "c_crest".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            output_dir: dir_lufs_fail.path().to_path_buf(),
            inline_pcm_by_clip_id: inline_crest,
        })
        .expect("crest export");
    assert!(!crest_res.checksheet.stems[0].lufs_pass);
    assert!(crest_res.checksheet.stems[0].ceiling_pass);
    assert!(!crest_res.checksheet.overall_pass);

    // 2-phase commit rollback: failing second rename restores original first file and cleans temps.
    let dir_rb = TempDirGuard::new("rollback");
    let first = dir_rb.path().join("a.wav");
    let second_is_dir = dir_rb.path().join("b.wav");
    fs::write(&first, b"ORIGINAL_A").unwrap();
    fs::create_dir(&second_is_dir).unwrap();
    let artifacts = vec![
        PendingStemArtifact {
            file_name: "a.wav".to_string(),
            target_path: first.clone(),
            bytes: b"NEW_A".to_vec(),
        },
        PendingStemArtifact {
            file_name: "b.wav".to_string(),
            target_path: second_is_dir,
            bytes: b"NEW_B".to_vec(),
        },
    ];
    assert!(io.commit_artifacts(dir_rb.path(), &artifacts).is_err());
    assert_eq!(fs::read(&first).unwrap(), b"ORIGINAL_A");
    assert!(list_temp_files(dir_rb.path()).is_empty());
}
