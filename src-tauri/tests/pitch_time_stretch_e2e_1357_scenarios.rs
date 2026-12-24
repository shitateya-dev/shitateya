//! E2E scenario tests for Issue #1357: Pure-Rust pitch-independent time stretching
//! and duration-independent pitch shifting across CLI (`shitateya [cli] pitch-time-stretch`),
//! MCP (`audio_pitch_time_stretch`, catalog 150 / full 153 / `--toolset audio` 14),
//! and Tauri IPC (`audio_pitch_time_stretch`).
//!
//! Reference scenario: `docs/system/scenarios/pitch-time-stretch-e2e-1357.md` (commit `421abe35`)

use std::f64::consts::PI;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};
use shitateya_core::features::audio_dsp::domain::{
    validate_pitch_time_budget, MAX_PITCH_TIME_INPUT_SAMPLES, MAX_PITCH_TIME_OUTPUT_SAMPLES,
};
use shitateya_lib::commands::audio_dsp::audio_pitch_time_stretch;
use shitateya_lib::contracts::PitchTimeStretchAudioInput;

const SR: u32 = 48_000;
const KSDATAFORMAT_SUBTYPE_PCM: [u8; 16] = [
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: [u8; 16] = [
    0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "shitateya-pitch-1357-{label}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }

    fn join(&self, name: impl AsRef<Path>) -> PathBuf {
        self.path.join(name)
    }

    fn assert_no_tmp_leftovers(&self) {
        let mut leftovers = Vec::new();
        for entry in fs::read_dir(&self.path).expect("read_dir") {
            let entry = entry.expect("dir entry");
            let name = entry.file_name().to_string_lossy().to_string();
            if name.contains(".shitateya-tmp-") {
                leftovers.push(name);
            }
        }
        assert!(
            leftovers.is_empty(),
            "leftover temporary files detected in {}: {:?}",
            self.path.display(),
            leftovers
        );
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn bin_path() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_shitateya"))
}

fn run_cli(args: &[&str]) -> Output {
    Command::new(bin_path())
        .args(args)
        .output()
        .expect("spawn shitateya")
}

fn run_cli_json(args: &[&str]) -> Value {
    let out = run_cli(args);
    assert_eq!(
        out.status.code(),
        Some(0),
        "CLI failed: args={args:?}\nstdout={}\nstderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8(out.stdout).expect("utf8 stdout");
    serde_json::from_str(&stdout).unwrap_or_else(|err| {
        panic!("CLI --json stdout must be pure JSON ({err}): {stdout}");
    })
}

fn mcp_roundtrip(extra_args: &[&str], requests: &[Value]) -> Vec<Value> {
    let mut cmd = Command::new(bin_path());
    cmd.arg("mcp");
    cmd.args(extra_args);
    let mut child = cmd
        .env_remove("SHITATEYA_MCP_TOOL_EXPOSURE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn shitateya mcp");

    {
        let stdin = child.stdin.as_mut().expect("stdin");
        for req in requests {
            writeln!(stdin, "{req}").expect("write mcp req");
        }
        stdin.flush().expect("flush mcp stdin");
    }
    drop(child.stdin.take());

    let stdout = child.stdout.take().expect("stdout");
    let responses: Vec<Value> = BufReader::new(stdout)
        .lines()
        .map(|line| serde_json::from_str(&line.expect("read line")).expect("parse mcp json"))
        .collect();
    let status = child.wait().expect("wait mcp");
    assert!(status.success(), "mcp exited non-zero: {status:?}");
    responses
}

fn mcp_call_ok(name: &str, args: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": name, "arguments": args }
    });
    let resps = mcp_roundtrip(&[], &[req]);
    let resp = &resps[0];
    assert!(resp.get("error").is_none(), "JSON-RPC error: {resp}");
    let result = &resp["result"];
    assert_eq!(result["isError"], false, "MCP tool error: {resp}");
    result["structuredContent"].clone()
}

fn mcp_call_err(name: &str, args: Value) -> String {
    let req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": name, "arguments": args }
    });
    let resps = mcp_roundtrip(&[], &[req]);
    let resp = &resps[0];
    if let Some(err) = resp.get("error") {
        return err.to_string();
    }
    let result = &resp["result"];
    assert_eq!(
        result["isError"], true,
        "expected MCP error for {name}({args}), got: {resp}"
    );
    result["content"][0]["text"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

fn encode_pcm_payload(samples: &[f32], format: &str) -> (u16, u16, usize, Vec<u8>) {
    let (tag, bits, bps): (u16, u16, usize) = match format {
        "pcm16" => (1, 16, 2),
        "pcm24" => (1, 24, 3),
        "float32" => (3, 32, 4),
        other => panic!("unsupported test format {other}"),
    };
    let mut data = Vec::with_capacity(samples.len() * bps);
    for &s in samples {
        match format {
            "pcm16" => {
                let c = f64::from(s).clamp(-1.0, 1.0);
                let q = if c >= 0.0 {
                    (c * 32_767.0).round()
                } else {
                    (c * 32_768.0).round()
                }
                .clamp(-32_768.0, 32_767.0) as i16;
                data.extend_from_slice(&q.to_le_bytes());
            }
            "pcm24" => {
                let c = f64::from(s).clamp(-1.0, 1.0);
                let q = if c >= 0.0 {
                    (c * 8_388_607.0).round()
                } else {
                    (c * 8_388_608.0).round()
                }
                .clamp(-8_388_608.0, 8_388_607.0) as i32;
                data.extend_from_slice(&q.to_le_bytes()[..3]);
            }
            "float32" => data.extend_from_slice(&s.to_le_bytes()),
            _ => unreachable!(),
        }
    }
    (tag, bits, bps, data)
}

fn write_wav(path: &Path, samples: &[f32], sample_rate_hz: u32, channels: u16, format: &str) {
    let (tag, bits, bps, data) = encode_pcm_payload(samples, format);
    let data_bytes = data.len() as u32;
    let pad = (data.len() & 1) as u32;
    let block_align = channels * bps as u16;
    let byte_rate = sample_rate_hz * u32::from(block_align);
    let mut out = Vec::with_capacity(44 + data.len() + pad as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes + pad).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&tag.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate_hz.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    out.extend_from_slice(&data);
    if pad == 1 {
        out.push(0);
    }
    fs::write(path, out).expect("write wav");
}

fn write_wav_with_odd_junk(
    path: &Path,
    samples: &[f32],
    sample_rate_hz: u32,
    channels: u16,
    format: &str,
) {
    let (tag, bits, bps, data) = encode_pcm_payload(samples, format);
    let junk = b"abc"; // 3 bytes (odd) -> requires 1 pad byte
    let data_bytes = data.len() as u32;
    let data_pad = (data.len() & 1) as u32;
    let block_align = channels * bps as u16;
    let byte_rate = sample_rate_hz * u32::from(block_align);
    let riff_size = 4 + (8 + junk.len() as u32 + 1) + (8 + 16) + (8 + data_bytes + data_pad);
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"JUNK");
    out.extend_from_slice(&(junk.len() as u32).to_le_bytes());
    out.extend_from_slice(junk);
    out.push(0);
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&tag.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate_hz.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    out.extend_from_slice(&data);
    if data_pad == 1 {
        out.push(0);
    }
    fs::write(path, out).expect("write wav with odd junk");
}

fn write_wav_extensible(
    path: &Path,
    samples: &[f32],
    sample_rate_hz: u32,
    channels: u16,
    format: &str,
    valid_bits_override: Option<u16>,
    subformat_override: Option<[u8; 16]>,
) {
    let (_tag, bits, bps, data) = encode_pcm_payload(samples, format);
    let subformat = subformat_override.unwrap_or(match format {
        "float32" => KSDATAFORMAT_SUBTYPE_IEEE_FLOAT,
        _ => KSDATAFORMAT_SUBTYPE_PCM,
    });
    let valid_bits = valid_bits_override.unwrap_or(bits);
    let data_bytes = data.len() as u32;
    let data_pad = (data.len() & 1) as u32;
    let block_align = channels * bps as u16;
    let byte_rate = sample_rate_hz * u32::from(block_align);
    let riff_size = 4 + (8 + 40) + (8 + data_bytes + data_pad);
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&0xFFFEu16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate_hz.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    out.extend_from_slice(&22u16.to_le_bytes()); // cbSize
    out.extend_from_slice(&valid_bits.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // dwChannelMask
    out.extend_from_slice(&subformat);
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    out.extend_from_slice(&data);
    if data_pad == 1 {
        out.push(0);
    }
    fs::write(path, out).expect("write extensible wav");
}

struct ReadWavInfo {
    sample_rate_hz: u32,
    channels: usize,
    bits_per_sample: u16,
    format_tag: u16,
    data_bytes: usize,
    samples: Vec<f32>,
}

fn read_wav(path: &Path) -> ReadWavInfo {
    let bytes = fs::read(path).expect("read wav");
    assert!(bytes.len() >= 44 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE");
    let riff_size = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    assert_eq!(
        riff_size + 8,
        bytes.len(),
        "RIFF size must match file length"
    );
    let mut pos = 12;
    let mut sample_rate_hz = 0;
    let mut channels = 0;
    let mut bits_per_sample = 0;
    let mut format_tag = 0;
    let mut data: Option<&[u8]> = None;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let payload = &bytes[pos + 8..pos + 8 + size];
        if id == b"fmt " {
            format_tag = u16::from_le_bytes(payload[0..2].try_into().unwrap());
            channels = u16::from_le_bytes(payload[2..4].try_into().unwrap()) as usize;
            sample_rate_hz = u32::from_le_bytes(payload[4..8].try_into().unwrap());
            bits_per_sample = u16::from_le_bytes(payload[14..16].try_into().unwrap());
        } else if id == b"data" {
            data = Some(payload);
            if size & 1 == 1 {
                assert_eq!(
                    bytes[pos + 8 + size],
                    0,
                    "odd data chunk must end with zero pad byte"
                );
            }
        }
        pos += 8 + size + (size & 1);
    }
    let data = data.expect("data chunk");
    let bps = (bits_per_sample / 8) as usize;
    let samples: Vec<f32> = match (format_tag, bits_per_sample) {
        (1, 16) => data
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| {
                let r = i16::from_le_bytes([c[0], c[1]]);
                if r >= 0 {
                    f32::from(r) / 32_767.0
                } else {
                    f32::from(r) / 32_768.0
                }
            })
            .collect(),
        (1, 24) => data
            .as_chunks::<3>()
            .0
            .iter()
            .map(|c| {
                let raw = ((c[2] as i8 as i32) << 16) | ((c[1] as i32) << 8) | (c[0] as i32);
                if raw >= 0 {
                    raw as f32 / 8_388_607.0
                } else {
                    raw as f32 / 8_388_608.0
                }
            })
            .collect(),
        (3, 32) => data
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect(),
        other => panic!("unexpected format {other:?}"),
    };
    assert_eq!(data.len(), samples.len() * bps);
    ReadWavInfo {
        sample_rate_hz,
        channels,
        bits_per_sample,
        format_tag,
        data_bytes: data.len(),
        samples,
    }
}

fn channel_slice(interleaved: &[f32], channels: usize, ch: usize) -> Vec<f32> {
    interleaved
        .chunks_exact(channels)
        .map(|frame| frame[ch])
        .collect()
}

fn interior_slice(samples: &[f32]) -> &[f32] {
    let margin = (samples.len() / 8).min(samples.len() / 4);
    &samples[margin..samples.len() - margin]
}

fn dft_mag_hann(samples: &[f32], sample_rate_hz: u32, freq_hz: f64) -> f64 {
    let n = samples.len();
    if n < 2 {
        return 0.0;
    }
    let sr = f64::from(sample_rate_hz);
    let mut re = 0.0_f64;
    let mut im = 0.0_f64;
    let mut w_sum = 0.0_f64;
    for (i, &s) in samples.iter().enumerate() {
        let w = 0.5 * (1.0 - (2.0 * PI * i as f64 / (n - 1) as f64).cos());
        let phase = 2.0 * PI * freq_hz * i as f64 / sr;
        let ws = w * f64::from(s);
        re += ws * phase.cos();
        im -= ws * phase.sin();
        w_sum += w;
    }
    2.0 * (re * re + im * im).sqrt() / w_sum.max(1e-12)
}

fn estimate_peak_freq_near(
    samples: &[f32],
    sample_rate_hz: u32,
    center_hz: f64,
    half_span_hz: f64,
) -> (f64, f64) {
    let steps = 40usize;
    let mut best_f = center_hz;
    let mut best_m = -1.0_f64;
    for i in 0..=steps {
        let f = center_hz - half_span_hz + (2.0 * half_span_hz) * (i as f64 / steps as f64);
        let m = dft_mag_hann(samples, sample_rate_hz, f);
        if m > best_m {
            best_m = m;
            best_f = f;
        }
    }
    // Fine refinement pass
    let fine_span = half_span_hz * 0.1;
    let mut fine_f = best_f;
    let mut fine_m = best_m;
    for i in 0..=40usize {
        let f = best_f - fine_span + (2.0 * fine_span) * (i as f64 / 40.0);
        let m = dft_mag_hann(samples, sample_rate_hz, f);
        if m > fine_m {
            fine_m = m;
            fine_f = f;
        }
    }
    (fine_f, fine_m)
}

fn cents_error(measured_hz: f64, target_hz: f64) -> f64 {
    1200.0 * (measured_hz / target_hz).log2()
}

fn rms_db(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    let rms = (sum_sq / samples.len() as f64).sqrt();
    if rms <= 1e-12 {
        -120.0
    } else {
        (20.0 * rms.log10()).clamp(-120.0, 120.0)
    }
}

fn make_harmonic_mono(frames: usize, sr: u32, f0: f64) -> Vec<f32> {
    (0..frames)
        .map(|i| {
            let t = i as f64 / f64::from(sr);
            (0.45 * (2.0 * PI * f0 * t).sin() + 0.25 * (2.0 * PI * (2.0 * f0) * t).sin()) as f32
        })
        .collect()
}

fn make_chord_stereo(frames: usize, sr: u32, f0: f64, f1: f64) -> Vec<f32> {
    let mut out = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / f64::from(sr);
        let l = (0.38 * (2.0 * PI * f0 * t).sin() + 0.22 * (2.0 * PI * f1 * t).sin()) as f32;
        let r = (0.36 * (2.0 * PI * f0 * t).sin() + 0.24 * (2.0 * PI * f1 * t + 0.4).sin()) as f32;
        out.push(l);
        out.push(r);
    }
    out
}

fn make_percussive_stereo(frames: usize, sr: u32) -> Vec<f32> {
    let mut out = Vec::with_capacity(frames * 2);
    let interval = (sr / 4) as usize;
    for i in 0..frames {
        let t = i as f64 / f64::from(sr);
        let pos = i % interval;
        let env = if pos < 960 {
            (-((pos as f64) / 140.0)).exp()
        } else {
            0.0
        };
        let click = env * (0.85 * (2.0 * PI * 2400.0 * t).sin() + 0.15 * (pos as f64 * 0.7).sin());
        let bed = 0.12 * (2.0 * PI * 330.0 * t).sin();
        out.push((click + bed) as f32);
        out.push((click * 0.9 + bed * 1.1) as f32);
    }
    out
}

#[test]
fn s1_time_stretch_preserves_pitch_exact_frames_and_metadata() {
    let dir = TempDir::new("s1");
    let frames = SR as usize; // 1.0 s

    let mono_in = dir.join("mono_voice.wav");
    let mono_samples = make_harmonic_mono(frames, SR, 220.0);
    write_wav(&mono_in, &mono_samples, SR, 1, "float32");

    for ratio in [1.5_f64, 0.75_f64] {
        let out_wav = dir.join(format!("mono_wsola_{ratio}.wav"));
        let ratio_s = ratio.to_string();
        let rep = run_cli_json(&[
            "cli",
            "pitch-time-stretch",
            "--input",
            mono_in.to_str().unwrap(),
            "--output",
            out_wav.to_str().unwrap(),
            "--mode",
            "speech_wsola",
            "--time-ratio",
            &ratio_s,
            "--json",
        ]);
        let expected_frames = (frames as f64 * ratio).round() as usize;
        assert_eq!(rep["input_frames"].as_u64(), Some(frames as u64));
        assert_eq!(rep["output_frames"].as_u64(), Some(expected_frames as u64));
        assert_eq!(rep["requested_mode"], "speech_wsola");
        assert_eq!(rep["resolved_algorithm"], "wsola");
        assert_eq!(rep["mode_selection_reason"], "explicit_wsola");
        assert_eq!(rep["output_bit_depth"], "float32");

        let wav = read_wav(&out_wav);
        assert_eq!(wav.sample_rate_hz, SR);
        assert_eq!(wav.channels, 1);
        assert_eq!(wav.bits_per_sample, 32);
        assert_eq!(wav.format_tag, 3);
        assert_eq!(wav.samples.len(), expected_frames);

        let (est_f0, _) = estimate_peak_freq_near(interior_slice(&wav.samples), SR, 220.0, 20.0);
        let c_err = cents_error(est_f0, 220.0);
        assert!(
            c_err.abs() <= 5.0,
            "WSOLA stretch {ratio}: f0={est_f0:.2}Hz ({c_err:+.2} cents)"
        );
        let rms_diff = (rms_db(&wav.samples) - rms_db(&mono_samples)).abs();
        assert!(rms_diff <= 3.0, "WSOLA stretch RMS diff={rms_diff:.2} dB");
        assert!(rep["peak_linear"].as_f64().unwrap() <= 1.0);
    }

    let stereo_in = dir.join("stereo_bgm.wav");
    let stereo_samples = make_chord_stereo(frames, SR, 440.0, 880.0);
    write_wav(&stereo_in, &stereo_samples, SR, 2, "float32");

    for ratio in [1.5_f64, 0.75_f64] {
        let out_wav = dir.join(format!("stereo_pv_{ratio}.wav"));
        let ratio_s = ratio.to_string();
        let rep = run_cli_json(&[
            "cli",
            "pitch-time-stretch",
            "--input",
            stereo_in.to_str().unwrap(),
            "--output",
            out_wav.to_str().unwrap(),
            "--mode",
            "music_phase_vocoder",
            "--time-ratio",
            &ratio_s,
            "--json",
        ]);
        let expected_frames = (frames as f64 * ratio).round() as usize;
        assert_eq!(rep["output_frames"].as_u64(), Some(expected_frames as u64));
        assert_eq!(rep["requested_mode"], "music_phase_vocoder");
        assert_eq!(rep["resolved_algorithm"], "phase_vocoder_locked");
        assert_eq!(
            rep["mode_selection_reason"],
            "explicit_phase_vocoder_locked"
        );

        let wav = read_wav(&out_wav);
        assert_eq!(wav.channels, 2);
        assert_eq!(wav.samples.len(), expected_frames * 2);
        let ch0 = channel_slice(&wav.samples, 2, 0);
        let (est_f0, _) = estimate_peak_freq_near(interior_slice(&ch0), SR, 440.0, 25.0);
        let c_err = cents_error(est_f0, 440.0);
        assert!(
            c_err.abs() <= 5.0,
            "PV stretch {ratio}: f0={est_f0:.2}Hz ({c_err:+.2} cents)"
        );
        let rms_diff = (rms_db(&wav.samples) - rms_db(&stereo_samples)).abs();
        assert!(rms_diff <= 3.0, "PV stretch RMS diff={rms_diff:.2} dB");
        assert!(rep["peak_linear"].as_f64().unwrap() <= 1.0);
    }

    dir.assert_no_tmp_leftovers();
}

#[test]
fn s2_pitch_shift_preserves_duration_and_rejects_dry_leak() {
    let dir = TempDir::new("s2");
    let frames = (SR as f64 * 0.8) as usize;
    let f0 = 440.0_f64;

    let mono_in = dir.join("mono_440.wav");
    let mono_samples: Vec<f32> = (0..frames)
        .map(|i| (0.5 * (2.0 * PI * f0 * i as f64 / f64::from(SR)).sin()) as f32)
        .collect();
    write_wav(&mono_in, &mono_samples, SR, 1, "float32");

    let stereo_in = dir.join("stereo_440.wav");
    let stereo_samples: Vec<f32> = mono_samples.iter().flat_map(|&s| [s, s]).collect();
    write_wav(&stereo_in, &stereo_samples, SR, 2, "float32");

    for (mode, in_path, ch) in [
        ("speech_wsola", &mono_in, 1usize),
        ("music_phase_vocoder", &stereo_in, 2usize),
    ] {
        for semitones in [12.0_f64, 7.0_f64, -5.0_f64, -12.0_f64] {
            let out_wav = dir.join(format!("{mode}_{semitones}.wav"));
            let st_s = semitones.to_string();
            let rep = run_cli_json(&[
                "cli",
                "pitch-time-stretch",
                "--input",
                in_path.to_str().unwrap(),
                "--output",
                out_wav.to_str().unwrap(),
                "--mode",
                mode,
                "--pitch-semitones",
                &st_s,
                "--json",
            ]);
            let expected_factor = 2.0_f64.powf(semitones / 12.0);
            let target_f0 = f0 * expected_factor;
            assert_eq!(rep["output_frames"].as_u64(), Some(frames as u64));
            assert!((rep["pitch_factor"].as_f64().unwrap() - expected_factor).abs() < 1e-9);

            let wav = read_wav(&out_wav);
            assert_eq!(wav.channels, ch);
            assert_eq!(wav.samples.len(), frames * ch);

            let ch0 = channel_slice(&wav.samples, ch, 0);
            let mid = interior_slice(&ch0);
            let (est_target, target_mag) =
                estimate_peak_freq_near(mid, SR, target_f0, (target_f0 * 0.08).max(20.0));
            let c_err = cents_error(est_target, target_f0);
            assert!(
                c_err.abs() <= 5.0,
                "{mode} {semitones:+}st: est={est_target:.2}Hz target={target_f0:.2}Hz ({c_err:+.2}c)"
            );
            // Dry/original pitch leakage must be <= -20 dB below target peak.
            let dry_mag = dft_mag_hann(mid, SR, f0);
            let dry_rel_db = 20.0 * ((dry_mag.max(1e-12)) / (target_mag.max(1e-12))).log10();
            assert!(
                dry_rel_db <= -20.0,
                "{mode} {semitones:+}st: dry leak at {f0}Hz is {dry_rel_db:+.2} dB (must be <= -20 dB)"
            );

            let rms_diff = (rms_db(&wav.samples) - rms_db(&mono_samples)).abs();
            assert!(
                rms_diff <= 4.0,
                "{mode} {semitones:+}st: RMS diff={rms_diff:.2} dB"
            );
            assert!(rep["peak_linear"].as_f64().unwrap() <= 1.0);
        }
    }

    dir.assert_no_tmp_leftovers();
}

#[test]
fn s3_combined_auto_determinism_limiter_bypass_transients_formats_and_stereo_independence() {
    let dir = TempDir::new("s3");
    let frames = (SR as f64 * 0.8) as usize;

    // 1. Combined time_ratio=1.25 + pitch_semitones=4.0
    let tone_in = dir.join("tone_440.wav");
    let tone_samples: Vec<f32> = (0..frames)
        .map(|i| (0.5 * (2.0 * PI * 440.0 * i as f64 / f64::from(SR)).sin()) as f32)
        .collect();
    write_wav(&tone_in, &tone_samples, SR, 1, "float32");
    let combo_out = dir.join("combo.wav");
    let combo_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        tone_in.to_str().unwrap(),
        "--output",
        combo_out.to_str().unwrap(),
        "--mode",
        "auto",
        "--time-ratio",
        "1.25",
        "--pitch-semitones",
        "4",
        "--json",
    ]);
    let combo_expected = (frames as f64 * 1.25).round() as usize;
    assert_eq!(
        combo_rep["output_frames"].as_u64(),
        Some(combo_expected as u64)
    );
    assert_eq!(combo_rep["requested_mode"], "auto");
    assert_eq!(combo_rep["resolved_algorithm"], "wsola");
    assert_eq!(combo_rep["mode_selection_reason"], "auto_mono_wsola");
    let combo_wav = read_wav(&combo_out);
    let combo_mid = interior_slice(&combo_wav.samples);
    let target_4 = 440.0 * 2.0_f64.powf(4.0 / 12.0);
    let (est_4, mag_4) = estimate_peak_freq_near(combo_mid, SR, target_4, 40.0);
    assert!(cents_error(est_4, target_4).abs() <= 5.0);
    let dry_db = 20.0 * (dft_mag_hann(combo_mid, SR, 440.0).max(1e-12) / mag_4.max(1e-12)).log10();
    assert!(dry_db <= -20.0, "combo dry leak {dry_db:+.2} dB");

    // 2. Determinism (byte-for-byte identical output & report)
    let combo_out_2 = dir.join("combo2.wav");
    let combo_rep_2 = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        tone_in.to_str().unwrap(),
        "--output",
        combo_out_2.to_str().unwrap(),
        "--mode",
        "wsola",
        "--time-ratio",
        "1.25",
        "--pitch-semitones",
        "4",
        "--json",
    ]);
    assert_eq!(combo_rep_2["requested_mode"], "speech_wsola");
    assert_eq!(combo_rep_2["resolved_algorithm"], "wsola");
    assert_eq!(
        fs::read(&combo_out).unwrap(),
        fs::read(&combo_out_2).unwrap()
    );

    // Stereo auto selection + alias normalization
    let st_in = dir.join("stereo.wav");
    let st_samples = make_chord_stereo(frames, SR, 440.0, 660.0);
    write_wav(&st_in, &st_samples, SR, 2, "float32");
    let st_auto = dir.join("stereo_auto.wav");
    let st_auto_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        st_in.to_str().unwrap(),
        "--output",
        st_auto.to_str().unwrap(),
        "--mode",
        "auto",
        "--time-ratio",
        "1.1",
        "--json",
    ]);
    assert_eq!(st_auto_rep["resolved_algorithm"], "phase_vocoder_locked");
    assert_eq!(
        st_auto_rep["mode_selection_reason"],
        "auto_stereo_phase_vocoder_locked"
    );
    let st_alias = dir.join("stereo_alias.wav");
    let st_alias_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        st_in.to_str().unwrap(),
        "--output",
        st_alias.to_str().unwrap(),
        "--mode",
        "phase_vocoder_locked",
        "--time-ratio",
        "1.1",
        "--json",
    ]);
    assert_eq!(st_alias_rep["requested_mode"], "music_phase_vocoder");
    assert_eq!(fs::read(&st_auto).unwrap(), fs::read(&st_alias).unwrap());

    // 3. Limiter ceiling 0.3 (precondition input peak > 0.3)
    let hot_in = dir.join("hot.wav");
    let hot_samples: Vec<f32> = (0..frames)
        .map(|i| (0.85 * (2.0 * PI * 440.0 * i as f64 / f64::from(SR)).sin()) as f32)
        .collect();
    assert!(hot_samples.iter().any(|&s| s.abs() > 0.3));
    write_wav(&hot_in, &hot_samples, SR, 1, "float32");

    let lim_f32 = dir.join("lim_f32.wav");
    let lim_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        hot_in.to_str().unwrap(),
        "--output",
        lim_f32.to_str().unwrap(),
        "--limiter-ceiling-linear",
        "0.3",
        "--json",
    ]);
    assert_eq!(lim_rep["limiter_engaged"], true);
    let lim_peak = lim_rep["peak_linear"].as_f64().unwrap();
    assert!((0.25..=0.3).contains(&lim_peak), "lim_peak={lim_peak}");
    assert!(lim_rep["output_rms_db"].as_f64().unwrap() >= -20.0);
    let lim_wav = read_wav(&lim_f32);
    assert!(lim_wav.samples.iter().all(|&s| s.abs() <= 0.3));

    let lim_p16 = dir.join("lim_p16.wav");
    run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        hot_in.to_str().unwrap(),
        "--output",
        lim_p16.to_str().unwrap(),
        "--limiter-ceiling-linear",
        "0.3",
        "--bit-depth",
        "pcm16",
        "--json",
    ]);
    let lim_p16_wav = read_wav(&lim_p16);
    assert!(lim_p16_wav
        .samples
        .iter()
        .all(|&s| f64::from(s).abs() <= 0.3 + 1.0 / 32_767.0));

    // 4. Unity bypass + dry_wet_mix=0.0 bit-exact roundtrip (limiter_ceiling_linear=None)
    let unity_out = dir.join("unity.wav");
    let unity_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        tone_in.to_str().unwrap(),
        "--output",
        unity_out.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(unity_rep["processed_frames"], 0);
    let unity_wav = read_wav(&unity_out);
    assert_eq!(unity_wav.samples.len(), tone_samples.len());
    for (a, b) in tone_samples.iter().zip(unity_wav.samples.iter()) {
        assert_eq!(a.to_bits(), b.to_bits());
    }

    let dry0_out = dir.join("dry0.wav");
    let dry0_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        tone_in.to_str().unwrap(),
        "--output",
        dry0_out.to_str().unwrap(),
        "--pitch-semitones",
        "12",
        "--dry-wet-mix",
        "0.0",
        "--json",
    ]);
    assert_eq!(dry0_rep["processed_frames"], 0);
    assert_eq!(read_wav(&dry0_out).samples, tone_samples);

    // dry_wet_mix=0.5 blends original (440 Hz) and shifted (880 Hz)
    let dry05_out = dir.join("dry05.wav");
    let wet10_out = dir.join("wet10.wav");
    run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        tone_in.to_str().unwrap(),
        "--output",
        dry05_out.to_str().unwrap(),
        "--pitch-semitones",
        "12",
        "--dry-wet-mix",
        "0.5",
        "--json",
    ]);
    run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        tone_in.to_str().unwrap(),
        "--output",
        wet10_out.to_str().unwrap(),
        "--pitch-semitones",
        "12",
        "--dry-wet-mix",
        "1.0",
        "--json",
    ]);
    let dry05_bytes = fs::read(&dry05_out).unwrap();
    assert_ne!(dry05_bytes, fs::read(&dry0_out).unwrap());
    assert_ne!(dry05_bytes, fs::read(&wet10_out).unwrap());
    let dry05_wav = read_wav(&dry05_out);
    let mid05 = interior_slice(&dry05_wav.samples);
    assert!(dft_mag_hann(mid05, SR, 440.0) > 0.12);
    assert!(dft_mag_hann(mid05, SR, 880.0) > 0.12);

    // 5. All-zero silence (including -0.0)
    let silent_in = dir.join("silence.wav");
    write_wav(&silent_in, &vec![-0.0_f32; 4096], SR, 1, "float32");
    let silent_out = dir.join("silence_out.wav");
    let silent_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        silent_in.to_str().unwrap(),
        "--output",
        silent_out.to_str().unwrap(),
        "--time-ratio",
        "1.5",
        "--json",
    ]);
    assert_eq!(silent_rep["input_rms_db"], -120.0);
    assert_eq!(silent_rep["output_rms_db"], -120.0);
    assert_eq!(silent_rep["peak_db"], -120.0);
    assert_eq!(
        silent_rep["peak_linear"].as_f64().unwrap().to_bits(),
        0.0_f64.to_bits()
    );
    assert!(read_wav(&silent_out)
        .samples
        .iter()
        .all(|&s| s.to_bits() == 0.0_f32.to_bits()));

    // 6. Transients, sensitivity, FFT sizes
    let perc_in = dir.join("perc.wav");
    write_wav(
        &perc_in,
        &make_percussive_stereo(SR as usize, SR),
        SR,
        2,
        "float32",
    );
    let tr_on = dir.join("tr_on.wav");
    let tr_off = dir.join("tr_off.wav");
    let tr_low_sens = dir.join("tr_low_sens.wav");
    let rep_tr_on = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        perc_in.to_str().unwrap(),
        "--output",
        tr_on.to_str().unwrap(),
        "--mode",
        "music_phase_vocoder",
        "--time-ratio",
        "1.35",
        "--transient-sensitivity",
        "0.5",
        "--json",
    ]);
    let rep_tr_off = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        perc_in.to_str().unwrap(),
        "--output",
        tr_off.to_str().unwrap(),
        "--mode",
        "music_phase_vocoder",
        "--time-ratio",
        "1.35",
        "--no-preserve-transients",
        "--json",
    ]);
    let rep_tr_high_thresh = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        perc_in.to_str().unwrap(),
        "--output",
        tr_low_sens.to_str().unwrap(),
        "--mode",
        "music_phase_vocoder",
        "--time-ratio",
        "1.35",
        "--transient-sensitivity",
        "5.0",
        "--json",
    ]);
    assert!(rep_tr_on["transient_resets"].as_u64().unwrap() > 0);
    assert_eq!(rep_tr_off["transient_resets"], 0);
    assert_ne!(fs::read(&tr_on).unwrap(), fs::read(&tr_off).unwrap());
    assert!(
        rep_tr_on["transient_resets"].as_u64().unwrap()
            != rep_tr_high_thresh["transient_resets"].as_u64().unwrap()
            || fs::read(&tr_on).unwrap() != fs::read(&tr_low_sens).unwrap()
    );

    let fft_1024 = dir.join("fft_1024.wav");
    let fft_2048 = dir.join("fft_2048.wav");
    let fft_4096 = dir.join("fft_4096.wav");
    for (size, out) in [
        ("1024", &fft_1024),
        ("2048", &fft_2048),
        ("4096", &fft_4096),
    ] {
        run_cli_json(&[
            "cli",
            "pitch-time-stretch",
            "--input",
            perc_in.to_str().unwrap(),
            "--output",
            out.to_str().unwrap(),
            "--mode",
            "music_phase_vocoder",
            "--time-ratio",
            "1.2",
            "--fft-size",
            size,
            "--json",
        ]);
    }
    assert_ne!(fs::read(&fft_1024).unwrap(), fs::read(&fft_4096).unwrap());

    // 7. Formats, WAVE_FORMAT_EXTENSIBLE, odd JUNK, uppercase .WAV, odd-frame mono PCM24 pad & waveform fidelity
    let odd_frames = 4801usize;
    let odd_mono = make_harmonic_mono(odd_frames, SR, 330.0);
    let p24_upper = dir.join("ODD_PCM24.WAV");
    write_wav_with_odd_junk(&p24_upper, &odd_mono, SR, 1, "pcm24");
    let p24_out = dir.join("odd_pcm24_out.wav");
    let p24_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        p24_upper.to_str().unwrap(),
        "--output",
        p24_out.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(p24_rep["output_bit_depth"], "pcm24");
    let p24_wav = read_wav(&p24_out);
    assert_eq!(p24_wav.bits_per_sample, 24);
    assert_eq!(p24_wav.data_bytes, odd_frames * 3); // odd bytes -> pad verified in read_wav!
    assert!((rms_db(&p24_wav.samples) - rms_db(&odd_mono)).abs() < 0.01);
    let max_sample_err = p24_wav
        .samples
        .iter()
        .zip(odd_mono.iter())
        .fold(0.0_f32, |acc, (a, b)| acc.max((a - b).abs()));
    assert!(
        max_sample_err < 1e-5,
        "PCM24 roundtrip max error={max_sample_err}"
    );

    let ext_p24 = dir.join("ext_p24.wav");
    write_wav_extensible(&ext_p24, &odd_mono, SR, 1, "pcm24", None, None);
    let ext_p16_out = dir.join("ext_to_16.wav");
    let ext_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        ext_p24.to_str().unwrap(),
        "--output",
        ext_p16_out.to_str().unwrap(),
        "--bit-depth",
        "16",
        "--json",
    ]);
    assert_eq!(ext_rep["output_bit_depth"], "pcm16");
    let ext_wav = read_wav(&ext_p16_out);
    assert_eq!(ext_wav.bits_per_sample, 16);
    assert!((rms_db(&ext_wav.samples) - rms_db(&odd_mono)).abs() < 0.05);

    let ext_f32 = dir.join("ext_f32.wav");
    write_wav_extensible(&ext_f32, &odd_mono, SR, 1, "float32", None, None);
    let ext_f32_out = dir.join("ext_f32_to_24.wav");
    let ext_f32_rep = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        ext_f32.to_str().unwrap(),
        "--output",
        ext_f32_out.to_str().unwrap(),
        "--bit-depth",
        "24",
        "--json",
    ]);
    assert_eq!(ext_f32_rep["output_bit_depth"], "pcm24");
    assert!((rms_db(&read_wav(&ext_f32_out).samples) - rms_db(&odd_mono)).abs() < 0.01);

    // 8. Stereo L/R independence (L=440Hz, R=660Hz)
    let lr_in = dir.join("lr_indep.wav");
    let mut lr_samples = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let t = i as f64 / f64::from(SR);
        lr_samples.push((0.5 * (2.0 * PI * 440.0 * t).sin()) as f32);
        lr_samples.push((0.5 * (2.0 * PI * 660.0 * t).sin()) as f32);
    }
    write_wav(&lr_in, &lr_samples, SR, 2, "float32");
    let lr_out = dir.join("lr_indep_out.wav");
    run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        lr_in.to_str().unwrap(),
        "--output",
        lr_out.to_str().unwrap(),
        "--time-ratio",
        "1.3",
        "--json",
    ]);
    let lr_wav = read_wav(&lr_out);
    let lr_l = channel_slice(&lr_wav.samples, 2, 0);
    let lr_r = channel_slice(&lr_wav.samples, 2, 1);
    let l_mid = interior_slice(&lr_l);
    let r_mid = interior_slice(&lr_r);
    assert!(dft_mag_hann(l_mid, SR, 440.0) > dft_mag_hann(l_mid, SR, 660.0) * 10.0);
    assert!(dft_mag_hann(r_mid, SR, 660.0) > dft_mag_hann(r_mid, SR, 440.0) * 10.0);

    dir.assert_no_tmp_leftovers();
}

#[test]
fn s4_cli_mcp_149_discovery_and_tauri_ipc_e2e_parity() {
    let dir = TempDir::new("s4");

    // Help & cli info
    let help = run_cli(&["--help"]);
    assert_eq!(help.status.code(), Some(0));
    let help_text = String::from_utf8_lossy(&help.stdout);
    assert!(help_text.contains("pitch-time-stretch"));
    assert!(help_text.contains("153 tools"));
    assert!(help_text.contains("150 operations"));

    let info = run_cli_json(&["cli", "info"]);
    let cmds = info["commands"].as_array().expect("commands array");
    assert!(cmds.iter().any(|c| c == "pitch-time-stretch"));

    let list_ops = run_cli_json(&["cli", "list-ops", "--json"]);
    assert_eq!(list_ops["total_catalog_count"], 150);
    assert_eq!(list_ops["returned_count"], 150);

    // MCP exposure modes
    let list_req = [json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})];
    let compact = mcp_roundtrip(&[], &list_req);
    let compact_tools = compact[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(compact_tools.len(), 10);
    assert!(!compact_tools
        .iter()
        .any(|t| t["name"] == "audio_pitch_time_stretch"));

    let full = mcp_roundtrip(&["--tool-exposure", "full"], &list_req);
    let full_tools = full[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(full_tools.len(), 153);
    assert!(full_tools
        .iter()
        .any(|t| t["name"] == "audio_pitch_time_stretch"));

    let audio_ts = mcp_roundtrip(&["--toolset", "audio"], &list_req);
    let audio_tools = audio_ts[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(audio_tools.len(), 14, "3 meta + 11 audio = 14");
    assert!(audio_tools
        .iter()
        .any(|t| t["name"] == "audio_pitch_time_stretch"));

    // Discovery via search_tools / describe_tool
    for q in [
        json!({ "query": "pitch" }),
        json!({ "query": "ストレッチ" }),
        json!({ "category": "audio" }),
    ] {
        let found = mcp_call_ok("search_tools", q.clone());
        assert!(
            found["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["name"] == "audio_pitch_time_stretch"),
            "search_tools({q}) must find audio_pitch_time_stretch"
        );
    }
    let desc = mcp_call_ok(
        "describe_tool",
        json!({ "name": "audio_pitch_time_stretch" }),
    );
    assert_eq!(desc["name"], "audio_pitch_time_stretch");

    // 4-way parity: cli subcommand, top-level compat, MCP call_tool, direct tools/call, and Tauri IPC
    let in_wav = dir.join("parity_in.wav");
    write_wav(
        &in_wav,
        &make_chord_stereo(SR as usize / 2, SR, 440.0, 660.0),
        SR,
        2,
        "float32",
    );

    let out_cli = dir.join("out_cli.wav");
    let out_top = dir.join("out_top.wav");
    let out_mcp_meta = dir.join("out_mcp_meta.wav");
    let out_mcp_direct = dir.join("out_mcp_direct.wav");
    let out_ipc = dir.join("out_ipc.wav");

    let rep_cli = run_cli_json(&[
        "cli",
        "pitch-time-stretch",
        "--input",
        in_wav.to_str().unwrap(),
        "--output",
        out_cli.to_str().unwrap(),
        "--mode",
        "music_phase_vocoder",
        "--time-ratio",
        "1.2",
        "--pitch-semitones",
        "3",
        "--json",
    ]);
    let rep_top = run_cli_json(&[
        "pitch-time-stretch",
        "--input",
        in_wav.to_str().unwrap(),
        "--output",
        out_top.to_str().unwrap(),
        "--mode",
        "music_phase_vocoder",
        "--time-ratio",
        "1.2",
        "--pitch-semitones",
        "3",
        "--json",
    ]);
    let rep_mcp_meta = mcp_call_ok(
        "call_tool",
        json!({
            "name": "audio_pitch_time_stretch",
            "arguments": {
                "input_path": in_wav.to_str().unwrap(),
                "output_path": out_mcp_meta.to_str().unwrap(),
                "mode": "music_phase_vocoder",
                "time_ratio": 1.2,
                "pitch_semitones": 3.0
            }
        }),
    );
    let rep_mcp_direct = mcp_call_ok(
        "audio_pitch_time_stretch",
        json!({
            "input_path": in_wav.to_str().unwrap(),
            "output_path": out_mcp_direct.to_str().unwrap(),
            "mode": "music_phase_vocoder",
            "time_ratio": 1.2,
            "pitch_semitones": 3.0
        }),
    );
    let rep_ipc =
        tauri::async_runtime::block_on(audio_pitch_time_stretch(PitchTimeStretchAudioInput {
            input_path: in_wav.to_string_lossy().to_string(),
            output_path: out_ipc.to_string_lossy().to_string(),
            mode: Some("music_phase_vocoder".to_string()),
            time_ratio: Some(1.2),
            pitch_semitones: Some(3.0),
            fft_size: None,
            preserve_transients: None,
            transient_sensitivity: None,
            dry_wet_mix: None,
            limiter_ceiling_linear: None,
            output_bit_depth: None,
            overwrite: Some(false),
        }))
        .expect("IPC command must succeed");

    let ref_bytes = fs::read(&out_cli).unwrap();
    assert_eq!(ref_bytes, fs::read(&out_top).unwrap());
    assert_eq!(ref_bytes, fs::read(&out_mcp_meta).unwrap());
    assert_eq!(ref_bytes, fs::read(&out_mcp_direct).unwrap());
    assert_eq!(ref_bytes, fs::read(&out_ipc).unwrap());

    assert_eq!(rep_cli["output_frames"], rep_top["output_frames"]);
    assert_eq!(rep_cli["output_frames"], rep_mcp_meta["output_frames"]);
    assert_eq!(rep_cli["output_frames"], rep_mcp_direct["output_frames"]);
    assert_eq!(
        rep_cli["output_frames"].as_u64(),
        Some(u64::from(rep_ipc.output_frames))
    );
    assert_eq!(rep_ipc.resolved_algorithm, "phase_vocoder_locked");

    // IPC rejects empty/whitespace strings strictly
    for bad_input in [
        PitchTimeStretchAudioInput {
            input_path: "   ".to_string(),
            output_path: dir.join("ipc_bad1.wav").to_string_lossy().to_string(),
            mode: None,
            time_ratio: None,
            pitch_semitones: None,
            fft_size: None,
            preserve_transients: None,
            transient_sensitivity: None,
            dry_wet_mix: None,
            limiter_ceiling_linear: None,
            output_bit_depth: None,
            overwrite: None,
        },
        PitchTimeStretchAudioInput {
            input_path: in_wav.to_string_lossy().to_string(),
            output_path: "".to_string(),
            mode: None,
            time_ratio: None,
            pitch_semitones: None,
            fft_size: None,
            preserve_transients: None,
            transient_sensitivity: None,
            dry_wet_mix: None,
            limiter_ceiling_linear: None,
            output_bit_depth: None,
            overwrite: None,
        },
        PitchTimeStretchAudioInput {
            input_path: in_wav.to_string_lossy().to_string(),
            output_path: dir.join("ipc_bad3.wav").to_string_lossy().to_string(),
            mode: Some("   ".to_string()),
            time_ratio: None,
            pitch_semitones: None,
            fft_size: None,
            preserve_transients: None,
            transient_sensitivity: None,
            dry_wet_mix: None,
            limiter_ceiling_linear: None,
            output_bit_depth: None,
            overwrite: None,
        },
        PitchTimeStretchAudioInput {
            input_path: in_wav.to_string_lossy().to_string(),
            output_path: dir.join("ipc_bad4.wav").to_string_lossy().to_string(),
            mode: None,
            time_ratio: None,
            pitch_semitones: None,
            fft_size: None,
            preserve_transients: None,
            transient_sensitivity: None,
            dry_wet_mix: None,
            limiter_ceiling_linear: None,
            output_bit_depth: Some("".to_string()),
            overwrite: None,
        },
    ] {
        assert!(
            tauri::async_runtime::block_on(audio_pitch_time_stretch(bad_input)).is_err(),
            "IPC must reject blank/empty strings"
        );
    }

    dir.assert_no_tmp_leftovers();
}

#[test]
fn s5_security_boundaries_corrupt_inputs_budget_and_non_destructive_failures() {
    let dir = TempDir::new("s5");
    let valid_in = dir.join("valid.wav");
    write_wav(
        &valid_in,
        &make_harmonic_mono(4096, SR, 440.0),
        SR,
        1,
        "float32",
    );
    let valid_in_bytes = fs::read(&valid_in).unwrap();

    let sentinel = dir.join("sentinel.wav");
    let sentinel_bytes = b"DO-NOT-TOUCH-SENTINEL-1357".to_vec();
    fs::write(&sentinel, &sentinel_bytes).unwrap();

    // Corrupt WAV fixtures
    let bad_hdr = dir.join("bad_hdr.wav");
    fs::write(&bad_hdr, b"NOT-A-WAVE-FILE").unwrap();

    let bad_riff_lt4 = dir.join("bad_riff_lt4.wav");
    fs::write(
        &bad_riff_lt4,
        [b'R', b'I', b'F', b'F', 2, 0, 0, 0, b'W', b'A', b'V', b'E'],
    )
    .unwrap();

    let truncated_chunk = dir.join("trunc_chunk.wav");
    let mut trunc = b"RIFF".to_vec();
    trunc.extend_from_slice(&36u32.to_le_bytes());
    trunc.extend_from_slice(b"WAVEfmt ");
    trunc.extend_from_slice(&16u32.to_le_bytes());
    trunc.extend_from_slice(&[0u8; 8]);
    fs::write(&truncated_chunk, trunc).unwrap();

    let overflow_chunk = dir.join("overflow_chunk.wav");
    let mut ovf = b"RIFF".to_vec();
    ovf.extend_from_slice(&20u32.to_le_bytes());
    ovf.extend_from_slice(b"WAVEfmt ");
    ovf.extend_from_slice(&u32::MAX.to_le_bytes());
    ovf.extend_from_slice(&[0u8; 8]);
    fs::write(&overflow_chunk, ovf).unwrap();

    let dup_fmt = dir.join("dup_fmt.wav");
    let mut df = valid_in_bytes.clone();
    // Append an extra 16-byte fmt chunk and bump RIFF size
    let extra_fmt = [
        b'f', b'm', b't', b' ', 16, 0, 0, 0, 1, 0, 1, 0, 0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16,
        0,
    ];
    df.extend_from_slice(&extra_fmt);
    let new_sz = (df.len() - 8) as u32;
    df[4..8].copy_from_slice(&new_sz.to_le_bytes());
    fs::write(&dup_fmt, df).unwrap();

    let missing_data = dir.join("missing_data.wav");
    let mut md = b"RIFF".to_vec();
    md.extend_from_slice(&28u32.to_le_bytes());
    md.extend_from_slice(b"WAVEfmt ");
    md.extend_from_slice(&16u32.to_le_bytes());
    md.extend_from_slice(&[1, 0, 1, 0, 0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0]);
    fs::write(&missing_data, md).unwrap();

    let empty_data = dir.join("empty_data.wav");
    write_wav(&empty_data, &[], SR, 1, "pcm16");

    let bad_align = dir.join("bad_align.wav");
    let mut ba = valid_in_bytes.clone();
    ba[32..34].copy_from_slice(&8u16.to_le_bytes());
    fs::write(&bad_align, ba).unwrap();

    let odd_data_mod = dir.join("odd_data_mod.wav");
    let mut odm = b"RIFF".to_vec();
    odm.extend_from_slice(&42u32.to_le_bytes());
    odm.extend_from_slice(b"WAVEfmt ");
    odm.extend_from_slice(&16u32.to_le_bytes());
    odm.extend_from_slice(&[1, 0, 1, 0, 0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0]);
    odm.extend_from_slice(b"data");
    odm.extend_from_slice(&3u32.to_le_bytes());
    odm.extend_from_slice(&[0, 0, 0, 0]);
    fs::write(&odd_data_mod, odm).unwrap();

    let ext_short = dir.join("ext_short.wav");
    let mut es = b"RIFF".to_vec();
    es.extend_from_slice(&32u32.to_le_bytes());
    es.extend_from_slice(b"WAVEfmt ");
    es.extend_from_slice(&20u32.to_le_bytes());
    es.extend_from_slice(&0xFFFEu16.to_le_bytes());
    es.extend_from_slice(&[0u8; 18]);
    fs::write(&ext_short, es).unwrap();

    let ext_bad_valid_bits = dir.join("ext_bad_vbits.wav");
    write_wav_extensible(
        &ext_bad_valid_bits,
        &[0.1; 128],
        SR,
        1,
        "pcm24",
        Some(16),
        None,
    );

    let ext_bad_guid = dir.join("ext_bad_guid.wav");
    write_wav_extensible(
        &ext_bad_guid,
        &[0.1; 128],
        SR,
        1,
        "pcm24",
        None,
        Some([0xAA; 16]),
    );

    let sr_low = dir.join("sr_7999.wav");
    write_wav(&sr_low, &[0.1; 128], 7_999, 1, "float32");
    let sr_high = dir.join("sr_192001.wav");
    write_wav(&sr_high, &[0.1; 128], 192_001, 1, "float32");

    let ch3 = dir.join("ch3.wav");
    write_wav(&ch3, &[0.1; 300], SR, 3, "float32");

    let nan_wav = dir.join("nan.wav");
    write_wav(&nan_wav, &[0.0, f32::NAN, 0.1, 0.2], SR, 1, "float32");

    let non_wav = dir.join("not.txt");
    fs::write(&non_wav, b"hello").unwrap();

    for bad_in in [
        bad_hdr,
        bad_riff_lt4,
        truncated_chunk,
        overflow_chunk,
        dup_fmt,
        missing_data,
        empty_data,
        bad_align,
        odd_data_mod,
        ext_short,
        ext_bad_valid_bits,
        ext_bad_guid,
        sr_low,
        sr_high,
        ch3,
        nan_wav,
        non_wav,
        dir.join("missing.wav"),
        dir.path.clone(),
    ] {
        mcp_call_err(
            "audio_pitch_time_stretch",
            json!({
                "input_path": bad_in.to_string_lossy(),
                "output_path": sentinel.to_string_lossy(),
                "overwrite": true
            }),
        );
    }

    // Domain budget overflow checks (without allocating huge files)
    assert!(validate_pitch_time_budget(MAX_PITCH_TIME_INPUT_SAMPLES + 1, 1, 1.0).is_err());
    assert!(validate_pitch_time_budget(MAX_PITCH_TIME_OUTPUT_SAMPLES / 2, 1, 4.0).is_err());

    // Invalid parameters, JSON types, unknown/missing keys
    for bad_args in [
        json!({ "input_path": valid_in.to_string_lossy() }),
        json!({ "output_path": sentinel.to_string_lossy() }),
        json!({ "input_path": "  ", "output_path": sentinel.to_string_lossy() }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": dir.join("o.mp3").to_string_lossy() }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "time_ratio": 0.24, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "time_ratio": 4.01, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "pitch_semitones": -24.1, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "pitch_semitones": 24.1, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "fft_size": 512, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "fft_size": 2048.5, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "transient_sensitivity": 0.49, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "transient_sensitivity": 5.01, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "dry_wet_mix": -0.1, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "dry_wet_mix": 1.1, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "time_ratio": 1.5, "dry_wet_mix": 0.5, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "limiter_ceiling_linear": 0.0, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "limiter_ceiling_linear": 1.01, "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "mode": "unknown", "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "mode": "", "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "output_bit_depth": "pcm8", "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "output_bit_depth": "  ", "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": "true" }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "time_ratio": "1.5", "overwrite": true }),
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "unknown_key": 1, "overwrite": true }),
        // Existing sentinel with overwrite=false
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": sentinel.to_string_lossy(), "overwrite": false }),
        // Same file identity
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": valid_in.to_string_lossy(), "overwrite": true }),
        // Missing parent directory (must not auto-create)
        json!({ "input_path": valid_in.to_string_lossy(), "output_path": dir.join("no_such_dir").join("out.wav").to_string_lossy() }),
    ] {
        mcp_call_err("audio_pitch_time_stretch", bad_args);
    }
    assert!(!dir.join("no_such_dir").exists());

    // CLI syntax errors exit with code 2
    assert_eq!(
        run_cli(&["cli", "pitch-time-stretch", "--unknown-flag"])
            .status
            .code(),
        Some(2)
    );
    assert_eq!(
        run_cli(&[
            "cli",
            "pitch-time-stretch",
            "--input",
            valid_in.to_str().unwrap(),
            "--output",
            sentinel.to_str().unwrap(),
            "extra_pos",
        ])
        .status
        .code(),
        Some(2)
    );
    assert_eq!(
        run_cli(&[
            "cli",
            "pitch-time-stretch",
            "--input",
            valid_in.to_str().unwrap(),
            "--input",
            valid_in.to_str().unwrap(),
            "--output",
            sentinel.to_str().unwrap(),
        ])
        .status
        .code(),
        Some(2)
    );

    // Symlink & hardlink safety checks
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        let link_to_in = dir.join("link_in.wav");
        symlink(&valid_in, &link_to_in).unwrap();
        mcp_call_err(
            "audio_pitch_time_stretch",
            json!({
                "input_path": valid_in.to_string_lossy(),
                "output_path": link_to_in.to_string_lossy(),
                "overwrite": true
            }),
        );

        let hardlink_in = dir.join("hardlink_in.wav");
        fs::hard_link(&valid_in, &hardlink_in).unwrap();
        mcp_call_err(
            "audio_pitch_time_stretch",
            json!({
                "input_path": valid_in.to_string_lossy(),
                "output_path": hardlink_in.to_string_lossy(),
                "overwrite": true
            }),
        );

        let sub_dir = dir.join("dir_target");
        fs::create_dir(&sub_dir).unwrap();
        let dir_link = dir.join("dir_link.wav");
        symlink(&sub_dir, &dir_link).unwrap();
        mcp_call_err(
            "audio_pitch_time_stretch",
            json!({
                "input_path": valid_in.to_string_lossy(),
                "output_path": dir_link.to_string_lossy(),
                "overwrite": true
            }),
        );

        let dangling = dir.join("dangling.wav");
        symlink(dir.join("nowhere.wav"), &dangling).unwrap();
        mcp_call_err(
            "audio_pitch_time_stretch",
            json!({
                "input_path": valid_in.to_string_lossy(),
                "output_path": dangling.to_string_lossy(),
                "overwrite": false
            }),
        );

        let target_file = dir.join("target_file.wav");
        let target_bytes = b"TARGET-KEEP-INTACT".to_vec();
        fs::write(&target_file, &target_bytes).unwrap();
        let file_link = dir.join("file_link.wav");
        symlink(&target_file, &file_link).unwrap();

        mcp_call_err(
            "audio_pitch_time_stretch",
            json!({
                "input_path": valid_in.to_string_lossy(),
                "output_path": file_link.to_string_lossy(),
                "overwrite": false
            }),
        );
        assert_eq!(fs::read(&target_file).unwrap(), target_bytes);

        // overwrite=true replaces symlink entry without mutating symlink target
        mcp_call_ok(
            "audio_pitch_time_stretch",
            json!({
                "input_path": valid_in.to_string_lossy(),
                "output_path": file_link.to_string_lossy(),
                "overwrite": true
            }),
        );
        assert!(!fs::symlink_metadata(&file_link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&target_file).unwrap(), target_bytes);
    }

    assert_eq!(fs::read(&sentinel).unwrap(), sentinel_bytes);
    assert_eq!(fs::read(&valid_in).unwrap(), valid_in_bytes);
    dir.assert_no_tmp_leftovers();
}
