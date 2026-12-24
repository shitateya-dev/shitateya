//! E2E scenario tests for Issue #1296: Pure-Rust voice restoration
//! (spectral denoise, 50/60 Hz hum notch, de-plosive, de-esser) across
//! CLI (`shitateya [cli] restore-voice`) and MCP (`restore_voice_audio`).
//!
//! Reference scenario: `docs/system/scenarios/spectral-denoise-e2e-1296.md`

use std::f64::consts::PI;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};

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
            "shitateya-denoise-1296-{label}-{}-{seq}",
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

fn read_file_bytes(path: &Path) -> Vec<u8> {
    // Byte-for-byte snapshot avoids adding a dev-dependency crate (zero new deps).
    fs::read(path).expect("read sentinel bytes")
}

// Deterministic xorshift64 pseudo-random white noise in [-1, 1].
struct Rng(u64);
impl Rng {
    fn next_f64(&mut self) -> f64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        ((x as f64) / (u64::MAX as f64)) * 2.0 - 1.0
    }
}

fn write_wav(path: &Path, samples: &[f32], sample_rate_hz: u32, channels: u16, format: &str) {
    let (tag, bits, bps): (u16, u16, usize) = match format {
        "pcm16" => (1, 16, 2),
        "pcm24" => (1, 24, 3),
        "float32" => (3, 32, 4),
        other => panic!("unsupported test format {other}"),
    };
    let data_bytes = (samples.len() * bps) as u32;
    let block_align = channels * bps as u16;
    let byte_rate = sample_rate_hz * u32::from(block_align);
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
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
    for &s in samples {
        match format {
            "pcm16" => {
                let c = f64::from(s).clamp(-1.0, 1.0);
                let q = if c >= 0.0 { c * 32767.0 } else { c * 32768.0 }.round() as i16;
                out.extend_from_slice(&q.to_le_bytes());
            }
            "pcm24" => {
                let c = f64::from(s).clamp(-1.0, 1.0);
                let q = if c >= 0.0 {
                    c * 8388607.0
                } else {
                    c * 8388608.0
                }
                .round() as i32;
                out.extend_from_slice(&q.to_le_bytes()[..3]);
            }
            "float32" => out.extend_from_slice(&s.to_le_bytes()),
            _ => unreachable!(),
        }
    }
    fs::write(path, out).expect("write wav");
}

fn write_wav_extensible(
    path: &Path,
    samples: &[f32],
    sample_rate_hz: u32,
    channels: u16,
    is_float: bool,
) {
    let bits: u16 = if is_float { 32 } else { 16 };
    let bps = (bits / 8) as usize;
    let data_bytes = (samples.len() * bps) as u32;
    let block_align = channels * bps as u16;
    let byte_rate = sample_rate_hz * u32::from(block_align);
    let mut out = Vec::with_capacity(68 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(60 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&0xFFFEu16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate_hz.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    out.extend_from_slice(&22u16.to_le_bytes()); // cbSize
    out.extend_from_slice(&bits.to_le_bytes()); // validBitsPerSample
    out.extend_from_slice(&0u32.to_le_bytes()); // channelMask
    out.extend_from_slice(if is_float {
        &KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
    } else {
        &KSDATAFORMAT_SUBTYPE_PCM
    });
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        if is_float {
            out.extend_from_slice(&s.to_le_bytes());
        } else {
            let c = f64::from(s).clamp(-1.0, 1.0);
            let q = if c >= 0.0 { c * 32767.0 } else { c * 32768.0 }.round() as i16;
            out.extend_from_slice(&q.to_le_bytes());
        }
    }
    fs::write(path, out).expect("write extensible wav");
}

#[derive(Debug)]
struct WavMeta {
    format_tag: u16,
    channels: u16,
    sample_rate_hz: u32,
    bits_per_sample: u16,
    samples: Vec<f32>,
}

fn read_wav(path: &Path) -> WavMeta {
    let bytes = fs::read(path).expect("read wav");
    assert!(&bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE");
    let tag = u16::from_le_bytes([bytes[20], bytes[21]]);
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
    let sr = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
    let bits = u16::from_le_bytes([bytes[34], bytes[35]]);
    assert_eq!(&bytes[36..40], b"data");
    let data_len = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]) as usize;
    let data = &bytes[44..44 + data_len];
    let bps = (bits / 8) as usize;
    let count = data_len / bps;
    let mut samples = Vec::with_capacity(count);
    for i in 0..count {
        let off = i * bps;
        let s = match (tag, bits) {
            (1, 16) => {
                let raw = i16::from_le_bytes([data[off], data[off + 1]]);
                if raw >= 0 {
                    f32::from(raw) / 32767.0
                } else {
                    f32::from(raw) / 32768.0
                }
            }
            (1, 24) => {
                let raw = ((data[off + 2] as i8 as i32) << 16)
                    | ((data[off + 1] as i32) << 8)
                    | data[off] as i32;
                if raw >= 0 {
                    raw as f32 / 8388607.0
                } else {
                    raw as f32 / 8388608.0
                }
            }
            (3, 32) => f32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]),
            other => panic!("unexpected wav format {other:?}"),
        };
        samples.push(s);
    }
    WavMeta {
        format_tag: tag,
        channels,
        sample_rate_hz: sr,
        bits_per_sample: bits,
        samples,
    }
}

fn snr_db(reference: &[f32], actual: &[f32]) -> f64 {
    assert_eq!(reference.len(), actual.len());
    let mut sig = 0.0_f64;
    let mut err = 0.0_f64;
    for (&r, &a) in reference.iter().zip(actual.iter()) {
        let rf = f64::from(r);
        let diff = rf - f64::from(a);
        sig += rf * rf;
        err += diff * diff;
    }
    if err <= 1e-24 {
        return 240.0;
    }
    10.0 * (sig / err).log10()
}

fn tone_amp_db(samples: &[f32], start: usize, end: usize, freq_hz: f64, sr: u32) -> f64 {
    let n = (end - start) as f64;
    let mut re = 0.0_f64;
    let mut im = 0.0_f64;
    for (k, &s) in samples[start..end].iter().enumerate() {
        let angle = 2.0 * PI * freq_hz * (k as f64) / f64::from(sr);
        re += f64::from(s) * angle.cos();
        im += f64::from(s) * angle.sin();
    }
    let mag = (2.0 / n) * (re * re + im * im).sqrt();
    20.0 * mag.max(1e-12).log10()
}

fn rms_db(samples: &[f32]) -> f64 {
    let sum: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    let rms = (sum / samples.len().max(1) as f64).sqrt();
    20.0 * rms.max(1e-12).log10()
}

fn peak_db(samples: &[f32]) -> f64 {
    let pk = samples
        .iter()
        .fold(0.0_f64, |acc, &s| acc.max(f64::from(s).abs()));
    20.0 * pk.max(1e-12).log10()
}

fn make_noisy_voice_fixture() -> (Vec<f32>, Vec<f32>) {
    // 0.0..0.6s room tone noise only; 0.6..2.0s 1kHz speech proxy + same stationary noise.
    let frames = (SR as usize) * 2;
    let mut rng = Rng(0x1296_DEAD_BEEF_CAFE);
    let mut clean = Vec::with_capacity(frames);
    let mut noisy = Vec::with_capacity(frames);
    for i in 0..frames {
        let t = i as f64 / f64::from(SR);
        let noise = rng.next_f64() * 0.08;
        let speech = if (0.6..1.9).contains(&t) {
            0.35 * (2.0 * PI * 1000.0 * t).sin()
        } else {
            0.0
        };
        clean.push(speech as f32);
        noisy.push((speech + noise) as f32);
    }
    (clean, noisy)
}

fn make_hum_fixture(hum_hz: f64) -> Vec<f32> {
    let frames = (SR as usize) * 2;
    let mut out = Vec::with_capacity(frames);
    for i in 0..frames {
        let t = i as f64 / f64::from(SR);
        let mut v = 0.25 * (2.0 * PI * 440.0 * t).sin() + 0.25 * (2.0 * PI * 1000.0 * t).sin();
        for h in 1..=5 {
            v += (0.12 / h as f64) * (2.0 * PI * hum_hz * h as f64 * t).sin();
        }
        out.push(v as f32);
    }
    out
}

fn make_plosive_deesser_fixture() -> Vec<f32> {
    // 0.0..0.4s 440Hz+1kHz baseline; 0.4..0.7s 60Hz plosive burst; 0.9..1.2s 7kHz sibilance burst; 1.2..1.6s baseline
    let frames = (f64::from(SR) * 1.6) as usize;
    let mut out = Vec::with_capacity(frames);
    for i in 0..frames {
        let t = i as f64 / f64::from(SR);
        let mut v = 0.16 * (2.0 * PI * 440.0 * t).sin() + 0.16 * (2.0 * PI * 1000.0 * t).sin();
        if (0.4..0.7).contains(&t) {
            v += 0.50 * (2.0 * PI * 60.0 * t).sin();
        }
        if (0.9..1.2).contains(&t) {
            v += 0.45 * (2.0 * PI * 7000.0 * t).sin();
        }
        out.push(v as f32);
    }
    out
}

fn assert_hum_result(input: &[f32], output: &[f32], report: &Value, hum_hz: f64) {
    assert_eq!(report["processed_stft_frames"], 0);
    assert_eq!(report["used_auto_noise_profile"], false);
    assert_eq!(report["noise_profile_frames"], 0);
    let expected_harmonics: Vec<f64> = (1..=5).map(|h| hum_hz * h as f64).collect();
    let got_harmonics: Vec<f64> = report["applied_hum_harmonics_hz"]
        .as_array()
        .expect("applied_hum_harmonics_hz array")
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    assert_eq!(got_harmonics, expected_harmonics);

    // Measure steady state after filter settling (0.8s..1.8s)
    let s0 = (0.8 * f64::from(SR)) as usize;
    let s1 = (1.8 * f64::from(SR)) as usize;
    let mut hum_in_pow = 0.0_f64;
    let mut hum_out_pow = 0.0_f64;
    for h in 1..=5 {
        let f = hum_hz * h as f64;
        hum_in_pow += 10.0_f64.powf(tone_amp_db(input, s0, s1, f, SR) / 10.0);
        hum_out_pow += 10.0_f64.powf(tone_amp_db(output, s0, s1, f, SR) / 10.0);
    }
    let hum_reduction_db = 10.0 * (hum_in_pow / hum_out_pow.max(1e-24)).log10();
    assert!(
        hum_reduction_db >= 25.0,
        "hum {hum_hz}Hz reduction {hum_reduction_db:.2} dB < 25.0 dB"
    );
    for keep_hz in [440.0, 1000.0] {
        let drop_db =
            tone_amp_db(input, s0, s1, keep_hz, SR) - tone_amp_db(output, s0, s1, keep_hz, SR);
        assert!(
            drop_db < 1.5,
            "tone {keep_hz}Hz attenuated by {drop_db:.2} dB (>= 1.5 dB)"
        );
    }
}

fn assert_plosive_deesser_result(input: &[f32], output: &[f32], report: &Value) {
    assert_eq!(report["processed_stft_frames"], 0);
    assert_eq!(report["used_auto_noise_profile"], false);
    assert_eq!(report["noise_profile_frames"], 0);
    let max_dp = report["max_de_plosive_reduction_db"].as_f64().unwrap();
    let max_de = report["max_de_esser_reduction_db"].as_f64().unwrap();
    assert!(
        max_dp >= 4.0,
        "max_de_plosive_reduction_db={max_dp:.2} < 4.0"
    );
    assert!(max_de >= 4.0, "max_de_esser_reduction_db={max_de:.2} < 4.0");

    let pop0 = (0.45 * f64::from(SR)) as usize;
    let pop1 = (0.68 * f64::from(SR)) as usize;
    let pop_drop = peak_db(&input[pop0..pop1]) - peak_db(&output[pop0..pop1]);
    assert!(
        pop_drop >= 3.0,
        "plosive peak drop {pop_drop:.2} dB < 3.0 dB"
    );

    let sib0 = (0.95 * f64::from(SR)) as usize;
    let sib1 = (1.18 * f64::from(SR)) as usize;
    let sib_drop = rms_db(&input[sib0..sib1]) - rms_db(&output[sib0..sib1]);
    assert!(
        sib_drop >= 3.0,
        "sibilance rms drop {sib_drop:.2} dB < 3.0 dB"
    );

    let base0 = (1.25 * f64::from(SR)) as usize;
    let base1 = (1.55 * f64::from(SR)) as usize;
    for keep_hz in [440.0, 1000.0] {
        let drop_db = tone_amp_db(input, base0, base1, keep_hz, SR)
            - tone_amp_db(output, base0, base1, keep_hz, SR);
        assert!(
            drop_db < 1.5,
            "mid tone {keep_hz}Hz attenuated by {drop_db:.2} dB (>= 1.5 dB)"
        );
    }
}

#[test]
fn s1_cli_denoise_hum_plosive_deesser_and_lossless_roundtrip() {
    let dir = TempDir::new("s1_cli");

    // cli info includes restore-voice
    let info = run_cli_json(&["cli", "info"]);
    let cmds = info["commands"].as_array().unwrap();
    assert!(cmds.iter().any(|c| c == "restore-voice"));

    // 1. Stationary white noise: explicit window & auto noise floor via CLI + top-level alias
    let (clean, noisy) = make_noisy_voice_fixture();
    let noisy_wav = dir.join("noisy.wav");
    write_wav(&noisy_wav, &noisy, SR, 1, "float32");
    let snr_in = snr_db(&clean, &noisy);

    let out_explicit = dir.join("denoised_explicit.wav");
    let rep_exp = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        noisy_wav.to_str().unwrap(),
        "--output",
        out_explicit.to_str().unwrap(),
        "--noise-start",
        "0.0",
        "--noise-end",
        "0.5",
        "--json",
    ]);
    assert_eq!(rep_exp["used_auto_noise_profile"], false);
    assert_eq!(rep_exp["sample_rate_hz"], SR);
    assert_eq!(rep_exp["channels"], 1);
    assert_eq!(rep_exp["frames"], noisy.len() as u32);
    assert!(rep_exp["noise_profile_frames"].as_u64().unwrap() > 0);
    assert!(rep_exp["processed_stft_frames"].as_u64().unwrap() > 0);
    let wav_exp = read_wav(&out_explicit);
    let gain_exp = snr_db(&clean, &wav_exp.samples) - snr_in;
    assert!(
        gain_exp >= 10.0,
        "explicit SNR gain {gain_exp:.2} dB < 10.0 dB"
    );
    let speech0 = (0.7 * f64::from(SR)) as usize;
    let speech1 = (1.8 * f64::from(SR)) as usize;
    let tone_drop_exp = tone_amp_db(&clean, speech0, speech1, 1000.0, SR)
        - tone_amp_db(&wav_exp.samples, speech0, speech1, 1000.0, SR);
    assert!(
        tone_drop_exp < 1.5,
        "1kHz drop {tone_drop_exp:.2} dB >= 1.5 dB"
    );

    // Top-level compatible entrypoint (`shitateya restore-voice`) with auto noise floor
    let out_auto = dir.join("denoised_auto.wav");
    let rep_auto = run_cli_json(&[
        "restore-voice",
        "--input",
        noisy_wav.to_str().unwrap(),
        "--output",
        out_auto.to_str().unwrap(),
        "--json",
    ]);
    assert_eq!(rep_auto["used_auto_noise_profile"], true);
    assert!(rep_auto["noise_profile_frames"].as_u64().unwrap() > 0);
    assert!(rep_auto["processed_stft_frames"].as_u64().unwrap() > 0);
    let wav_auto = read_wav(&out_auto);
    let gain_auto = snr_db(&clean, &wav_auto.samples) - snr_in;
    assert!(
        gain_auto >= 10.0,
        "auto SNR gain {gain_auto:.2} dB < 10.0 dB"
    );
    let tone_drop_auto = tone_amp_db(&clean, speech0, speech1, 1000.0, SR)
        - tone_amp_db(&wav_auto.samples, speech0, speech1, 1000.0, SR);
    assert!(
        tone_drop_auto < 1.5,
        "auto 1kHz drop {tone_drop_auto:.2} dB >= 1.5 dB"
    );

    // 2. 50Hz & 60Hz hum removal with --no-denoise
    for hum_hz in [50_u32, 60_u32] {
        let hum_sig = make_hum_fixture(f64::from(hum_hz));
        let hum_in = dir.join(format!("hum_{hum_hz}.wav"));
        let hum_out = dir.join(format!("hum_{hum_hz}_out.wav"));
        write_wav(&hum_in, &hum_sig, SR, 1, "float32");
        let rep = run_cli_json(&[
            "cli",
            "restore-voice",
            "--input",
            hum_in.to_str().unwrap(),
            "--output",
            hum_out.to_str().unwrap(),
            "--no-denoise",
            "--hum-removal",
            "--hum-hz",
            &hum_hz.to_string(),
            "--json",
        ]);
        let decoded = read_wav(&hum_out);
        assert_hum_result(&hum_sig, &decoded.samples, &rep, f64::from(hum_hz));
    }

    // 3. De-plosive & de-esser with --no-denoise
    let pd_sig = make_plosive_deesser_fixture();
    let pd_in = dir.join("pd_in.wav");
    let pd_out = dir.join("pd_out.wav");
    write_wav(&pd_in, &pd_sig, SR, 1, "float32");
    let pd_rep = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        pd_in.to_str().unwrap(),
        "--output",
        pd_out.to_str().unwrap(),
        "--no-denoise",
        "--de-plosive",
        "--de-esser",
        "--json",
    ]);
    let pd_decoded = read_wav(&pd_out);
    assert_plosive_deesser_result(&pd_sig, &pd_decoded.samples, &pd_rep);

    // 4. Lossless zero-reduction roundtrip across 16/24-bit PCM, 32-bit float, 0xFFFE, clamp & 1/2/4ch
    let mono_len = 8192usize;
    let mono_sig: Vec<f32> = (0..mono_len)
        .map(|i| (0.4 * (2.0 * PI * 440.0 * i as f64 / f64::from(SR)).sin()) as f32)
        .collect();
    for (fmt, min_snr, ch) in [
        ("pcm16", 90.0, 1u16),
        ("pcm24", 100.0, 2u16),
        ("float32", 100.0, 4u16),
    ] {
        let mut interleaved = Vec::with_capacity(mono_len * ch as usize);
        for &sample in &mono_sig {
            for c in 0..ch {
                interleaved.push(sample * (0.9 - 0.1 * c as f32));
            }
        }
        let in_p = dir.join(format!("rt_{fmt}_{ch}ch.wav"));
        let out_p = dir.join(format!("rt_{fmt}_{ch}ch_out.wav"));
        write_wav(&in_p, &interleaved, SR, ch, fmt);
        let in_decoded = read_wav(&in_p);
        let rep = run_cli_json(&[
            "cli",
            "restore-voice",
            "--input",
            in_p.to_str().unwrap(),
            "--output",
            out_p.to_str().unwrap(),
            "--reduction-db",
            "0",
            "--json",
        ]);
        assert_eq!(rep["output_bit_depth"], fmt);
        assert_eq!(rep["channels"], ch);
        let out_decoded = read_wav(&out_p);
        assert_eq!(out_decoded.channels, ch);
        assert_eq!(out_decoded.sample_rate_hz, SR);
        let got_snr = snr_db(&in_decoded.samples, &out_decoded.samples);
        assert!(
            got_snr >= min_snr,
            "{fmt} {ch}ch SNR {got_snr:.2} dB < {min_snr:.1} dB"
        );
    }

    // WAVE_FORMAT_EXTENSIBLE (0xFFFE) input + explicit bit-depth conversion + float32 out-of-range clamping
    let ext_in = dir.join("ext_f32.wav");
    let ext_out = dir.join("ext_pcm16.wav");
    let mut ext_sig = mono_sig.clone();
    ext_sig[10] = 1.5;
    ext_sig[11] = -1.5;
    write_wav_extensible(&ext_in, &ext_sig, SR, 1, true);
    let ext_rep = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        ext_in.to_str().unwrap(),
        "--output",
        ext_out.to_str().unwrap(),
        "--no-denoise",
        "--bit-depth",
        "pcm16",
        "--json",
    ]);
    assert_eq!(ext_rep["output_bit_depth"], "pcm16");
    let ext_decoded = read_wav(&ext_out);
    assert_eq!(ext_decoded.format_tag, 1);
    assert_eq!(ext_decoded.bits_per_sample, 16);
    assert!((ext_decoded.samples[10] - 1.0).abs() < 1e-3);
    assert!((ext_decoded.samples[11] + 1.0).abs() < 1e-3);

    let ext_pcm_in = dir.join("ext_pcm16_in.wav");
    let ext_pcm_out = dir.join("ext_pcm24_out.wav");
    write_wav_extensible(&ext_pcm_in, &mono_sig, SR, 1, false);
    let ext_pcm_rep = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        ext_pcm_in.to_str().unwrap(),
        "--output",
        ext_pcm_out.to_str().unwrap(),
        "--no-denoise",
        "--bit-depth",
        "pcm24",
        "--json",
    ]);
    assert_eq!(ext_pcm_rep["output_bit_depth"], "pcm24");
    assert_eq!(read_wav(&ext_pcm_out).bits_per_sample, 24);

    // Explicit --bit-depth float32 conversion (pcm16 -> float32)
    let f32_conv_out = dir.join("conv_float32.wav");
    let f32_conv_rep = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        ext_pcm_in.to_str().unwrap(),
        "--output",
        f32_conv_out.to_str().unwrap(),
        "--no-denoise",
        "--bit-depth",
        "float32",
        "--json",
    ]);
    assert_eq!(f32_conv_rep["output_bit_depth"], "float32");
    let f32_conv_decoded = read_wav(&f32_conv_out);
    assert_eq!(f32_conv_decoded.format_tag, 3);
    assert_eq!(f32_conv_decoded.bits_per_sample, 32);

    // Unknown chunk with odd byte size + 1-byte padding (5B JUNK + 1B pad)
    let junk_in = dir.join("with_odd_junk.wav");
    let mut junk_bytes = fs::read(&ext_pcm_in).unwrap();
    let junk_chunk = b"JUNK\x05\x00\x00\x00ABCDE\x00";
    let mut rebuilt = Vec::with_capacity(junk_bytes.len() + junk_chunk.len());
    let new_riff_size =
        u32::from_le_bytes([junk_bytes[4], junk_bytes[5], junk_bytes[6], junk_bytes[7]])
            + junk_chunk.len() as u32;
    rebuilt.extend_from_slice(b"RIFF");
    rebuilt.extend_from_slice(&new_riff_size.to_le_bytes());
    rebuilt.extend_from_slice(&junk_bytes[8..12]);
    rebuilt.extend_from_slice(junk_chunk);
    rebuilt.extend_from_slice(&junk_bytes[12..]);
    junk_bytes.clear();
    fs::write(&junk_in, &rebuilt).expect("write junk wav");
    let junk_out = dir.join("from_odd_junk.wav");
    let junk_rep = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        junk_in.to_str().unwrap(),
        "--output",
        junk_out.to_str().unwrap(),
        "--no-denoise",
        "--json",
    ]);
    assert_eq!(junk_rep["frames"], mono_len as u32);
    assert_eq!(junk_rep["channels"], 1);

    // Odd-sized pcm24 output (1ch * 1025 frames * 3 bytes = 3075 bytes) gets RIFF 1-byte pad
    let odd_pcm24_in = dir.join("odd_pcm24_in.wav");
    write_wav(&odd_pcm24_in, &mono_sig[..1025], SR, 1, "pcm24");
    let odd_pcm24_out = dir.join("odd_pcm24_out.wav");
    let _ = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        odd_pcm24_in.to_str().unwrap(),
        "--output",
        odd_pcm24_out.to_str().unwrap(),
        "--no-denoise",
        "--json",
    ]);
    let odd_bytes = fs::read(&odd_pcm24_out).expect("read odd pcm24");
    assert_eq!(odd_bytes.len(), 44 + 3075 + 1);
    let odd_riff = u32::from_le_bytes([odd_bytes[4], odd_bytes[5], odd_bytes[6], odd_bytes[7]]);
    assert_eq!(odd_riff as usize + 8, odd_bytes.len());

    // .WAV uppercase extension accepted
    let upper_out = dir.join("UPPER.WAV");
    let upper_rep = run_cli_json(&[
        "cli",
        "restore-voice",
        "--input",
        ext_pcm_in.to_str().unwrap(),
        "--output",
        upper_out.to_str().unwrap(),
        "--no-denoise",
        "--json",
    ]);
    assert_eq!(upper_rep["channels"], 1);

    dir.assert_no_tmp_leftovers();
}

#[test]
fn s2_mcp_restore_voice_discovery_and_quantitative_quality() {
    let dir = TempDir::new("s2_mcp");

    // Compact mode must NOT expose restore_voice_audio (10 resident tools <= 12,000B)
    let compact = mcp_roundtrip(
        &[],
        &[json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })],
    );
    let compact_tools = compact[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(compact_tools.len(), 10);
    assert!(!compact_tools
        .iter()
        .any(|t| t["name"] == "restore_voice_audio"));

    // Full mode exposes 153 (150 catalog + 3 meta), --toolset audio exposes 13 (3 meta + 11 audio)
    let full = mcp_roundtrip(
        &["--tool-exposure", "full"],
        &[json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })],
    );
    assert_eq!(full[0]["result"]["tools"].as_array().unwrap().len(), 153);

    let audio_ts = mcp_roundtrip(
        &["--toolset", "audio"],
        &[json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })],
    );
    let audio_tools = audio_ts[0]["result"]["tools"].as_array().unwrap();
    assert_eq!(audio_tools.len(), 14);
    assert!(audio_tools
        .iter()
        .any(|t| t["name"] == "restore_voice_audio"));

    // Progressive discovery search_tools / describe_tool
    let found = mcp_call_ok("search_tools", json!({ "query": "歯擦音", "limit": 10 }));
    assert!(found["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "restore_voice_audio"));
    let desc = mcp_call_ok("describe_tool", json!({ "name": "restore_voice_audio" }));
    assert_eq!(desc["name"], "restore_voice_audio");

    // Denoise explicit & auto via call_tool and direct tools/call
    let (clean, noisy) = make_noisy_voice_fixture();
    let noisy_in = dir.join("noisy.wav");
    write_wav(&noisy_in, &noisy, SR, 1, "float32");
    let snr_in = snr_db(&clean, &noisy);
    let speech0 = (0.7 * f64::from(SR)) as usize;
    let speech1 = (1.8 * f64::from(SR)) as usize;

    let out_exp = dir.join("mcp_exp.wav");
    let rep_exp = mcp_call_ok(
        "call_tool",
        json!({
            "name": "restore_voice_audio",
            "arguments": {
                "input_path": noisy_in.to_str().unwrap(),
                "output_path": out_exp.to_str().unwrap(),
                "noise_profile_start_sec": 0.0,
                "noise_profile_end_sec": 0.5
            }
        }),
    );
    assert_eq!(rep_exp["used_auto_noise_profile"], false);
    let exp_wav = read_wav(&out_exp);
    assert!(snr_db(&clean, &exp_wav.samples) - snr_in >= 10.0);
    assert!(
        tone_amp_db(&clean, speech0, speech1, 1000.0, SR)
            - tone_amp_db(&exp_wav.samples, speech0, speech1, 1000.0, SR)
            < 1.5
    );

    let out_auto = dir.join("mcp_auto.wav");
    let rep_auto = mcp_call_ok(
        "restore_voice_audio",
        json!({
            "input_path": noisy_in.to_str().unwrap(),
            "output_path": out_auto.to_str().unwrap()
        }),
    );
    assert_eq!(rep_auto["used_auto_noise_profile"], true);
    let auto_wav = read_wav(&out_auto);
    assert!(snr_db(&clean, &auto_wav.samples) - snr_in >= 10.0);
    assert!(
        tone_amp_db(&clean, speech0, speech1, 1000.0, SR)
            - tone_amp_db(&auto_wav.samples, speech0, speech1, 1000.0, SR)
            < 1.5
    );

    // Hum 50/60 Hz
    for hum_hz in [50_u32, 60_u32] {
        let sig = make_hum_fixture(f64::from(hum_hz));
        let in_p = dir.join(format!("hum_{hum_hz}.wav"));
        let out_p = dir.join(format!("hum_{hum_hz}_out.wav"));
        write_wav(&in_p, &sig, SR, 1, "float32");
        let rep = mcp_call_ok(
            "restore_voice_audio",
            json!({
                "input_path": in_p.to_str().unwrap(),
                "output_path": out_p.to_str().unwrap(),
                "denoise_enabled": false,
                "hum_enabled": true,
                "hum_frequency_hz": hum_hz
            }),
        );
        assert_hum_result(&sig, &read_wav(&out_p).samples, &rep, f64::from(hum_hz));
    }

    // De-plosive + de-esser
    let pd_sig = make_plosive_deesser_fixture();
    let pd_in = dir.join("pd_in.wav");
    let pd_out = dir.join("pd_out.wav");
    write_wav(&pd_in, &pd_sig, SR, 1, "float32");
    let pd_rep = mcp_call_ok(
        "restore_voice_audio",
        json!({
            "input_path": pd_in.to_str().unwrap(),
            "output_path": pd_out.to_str().unwrap(),
            "denoise_enabled": false,
            "de_plosive_enabled": true,
            "de_esser_enabled": true
        }),
    );
    assert_plosive_deesser_result(&pd_sig, &read_wav(&pd_out).samples, &pd_rep);

    // Lossless roundtrip 16/24/float32 and 1/2/4ch
    let mono_len = 4096usize;
    let mono_sig: Vec<f32> = (0..mono_len)
        .map(|i| (0.35 * (2.0 * PI * 440.0 * i as f64 / f64::from(SR)).sin()) as f32)
        .collect();
    for (fmt, min_snr, ch) in [
        ("pcm16", 90.0, 1u16),
        ("pcm24", 100.0, 2u16),
        ("float32", 100.0, 4u16),
    ] {
        let mut interleaved = Vec::with_capacity(mono_len * ch as usize);
        for &sample in &mono_sig {
            for c in 0..ch {
                interleaved.push(sample * (0.9 - 0.1 * c as f32));
            }
        }
        let in_p = dir.join(format!("rt_{fmt}_{ch}.wav"));
        let out_p = dir.join(format!("rt_{fmt}_{ch}_out.wav"));
        write_wav(&in_p, &interleaved, SR, ch, fmt);
        let rep = mcp_call_ok(
            "restore_voice_audio",
            json!({
                "input_path": in_p.to_str().unwrap(),
                "output_path": out_p.to_str().unwrap(),
                "reduction_db": 0.0
            }),
        );
        assert_eq!(rep["channels"], ch);
        assert_eq!(rep["output_bit_depth"], fmt);
        let got_snr = snr_db(&read_wav(&in_p).samples, &read_wav(&out_p).samples);
        assert!(
            got_snr >= min_snr,
            "MCP {fmt} {ch}ch SNR {got_snr:.2} dB < {min_snr:.1} dB"
        );
    }

    dir.assert_no_tmp_leftovers();
}

#[test]
fn s3_rejects_corrupt_wav_invalid_params_and_unsafe_paths_without_damage() {
    let dir = TempDir::new("s3_safety");
    let valid_sig: Vec<f32> = (0..4096)
        .map(|i| (0.25 * (2.0 * PI * 440.0 * i as f64 / f64::from(SR)).sin()) as f32)
        .collect();
    let valid_in = dir.join("valid.wav");
    write_wav(&valid_in, &valid_sig, SR, 1, "float32");

    // Helper: craft malformed WAV variants
    let write_raw = |name: &str, bytes: &[u8]| -> PathBuf {
        let p = dir.join(name);
        fs::write(&p, bytes).expect("write malformed");
        p
    };

    let mut bad_nan = fs::read(&valid_in).unwrap();
    bad_nan[44..48].copy_from_slice(&f32::NAN.to_le_bytes());
    let mut bad_align = fs::read(&valid_in).unwrap();
    bad_align[32..34].copy_from_slice(&6u16.to_le_bytes());
    let mut bad_sr = fs::read(&valid_in).unwrap();
    bad_sr[24..28].copy_from_slice(&4000u32.to_le_bytes());
    let mut bad_ch9 = fs::read(&valid_in).unwrap();
    bad_ch9[22..24].copy_from_slice(&9u16.to_le_bytes());
    let mut bad_8bit = fs::read(&valid_in).unwrap();
    bad_8bit[34..36].copy_from_slice(&8u16.to_le_bytes());
    bad_8bit[32..34].copy_from_slice(&1u16.to_le_bytes());
    let mut empty_data = fs::read(&valid_in).unwrap()[..44].to_vec();
    empty_data[4..8].copy_from_slice(&36u32.to_le_bytes());
    empty_data[40..44].copy_from_slice(&0u32.to_le_bytes());
    let mut missing_data = Vec::new();
    missing_data.extend_from_slice(b"RIFF");
    missing_data.extend_from_slice(&28u32.to_le_bytes());
    missing_data.extend_from_slice(b"WAVEfmt ");
    missing_data.extend_from_slice(&16u32.to_le_bytes());
    missing_data.extend_from_slice(&[1, 0, 1, 0]);
    missing_data.extend_from_slice(&SR.to_le_bytes());
    missing_data.extend_from_slice(&(SR * 2).to_le_bytes());
    missing_data.extend_from_slice(&[2, 0, 16, 0]);

    let mut missing_fmt = Vec::new();
    missing_fmt.extend_from_slice(b"RIFF");
    missing_fmt.extend_from_slice(&16u32.to_le_bytes());
    missing_fmt.extend_from_slice(b"WAVEdata");
    missing_fmt.extend_from_slice(&4u32.to_le_bytes());
    missing_fmt.extend_from_slice(&[0, 0, 0, 0]);

    let mut bad_inf = fs::read(&valid_in).unwrap();
    bad_inf[44..48].copy_from_slice(&f32::INFINITY.to_le_bytes());
    let mut bad_ch0 = fs::read(&valid_in).unwrap();
    bad_ch0[22..24].copy_from_slice(&0u16.to_le_bytes());
    let mut bad_32int = fs::read(&valid_in).unwrap();
    bad_32int[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM tag with 32 bits
    let mut bad_64float = fs::read(&valid_in).unwrap();
    bad_64float[34..36].copy_from_slice(&64u16.to_le_bytes());
    bad_64float[32..34].copy_from_slice(&8u16.to_le_bytes());
    let mut trunc_data = fs::read(&valid_in).unwrap();
    trunc_data.truncate(trunc_data.len() - 10);

    let mut ext_short_fmt = Vec::new();
    ext_short_fmt.extend_from_slice(b"RIFF");
    ext_short_fmt.extend_from_slice(&40u32.to_le_bytes());
    ext_short_fmt.extend_from_slice(b"WAVEfmt ");
    ext_short_fmt.extend_from_slice(&16u32.to_le_bytes());
    ext_short_fmt.extend_from_slice(&0xFFFEu16.to_le_bytes());
    ext_short_fmt.extend_from_slice(&1u16.to_le_bytes());
    ext_short_fmt.extend_from_slice(&SR.to_le_bytes());
    ext_short_fmt.extend_from_slice(&(SR * 2).to_le_bytes());
    ext_short_fmt.extend_from_slice(&2u16.to_le_bytes());
    ext_short_fmt.extend_from_slice(&16u16.to_le_bytes());
    ext_short_fmt.extend_from_slice(b"data");
    ext_short_fmt.extend_from_slice(&4u32.to_le_bytes());
    ext_short_fmt.extend_from_slice(&[0, 0, 0, 0]);

    let mut ext_bad_guid = Vec::new();
    ext_bad_guid.extend_from_slice(b"RIFF");
    ext_bad_guid.extend_from_slice(&64u32.to_le_bytes());
    ext_bad_guid.extend_from_slice(b"WAVEfmt ");
    ext_bad_guid.extend_from_slice(&40u32.to_le_bytes());
    ext_bad_guid.extend_from_slice(&0xFFFEu16.to_le_bytes());
    ext_bad_guid.extend_from_slice(&1u16.to_le_bytes());
    ext_bad_guid.extend_from_slice(&SR.to_le_bytes());
    ext_bad_guid.extend_from_slice(&(SR * 2).to_le_bytes());
    ext_bad_guid.extend_from_slice(&2u16.to_le_bytes());
    ext_bad_guid.extend_from_slice(&16u16.to_le_bytes());
    ext_bad_guid.extend_from_slice(&22u16.to_le_bytes());
    ext_bad_guid.extend_from_slice(&16u16.to_le_bytes());
    ext_bad_guid.extend_from_slice(&0u32.to_le_bytes());
    ext_bad_guid.extend_from_slice(&[0xFF; 16]);
    ext_bad_guid.extend_from_slice(b"data");
    ext_bad_guid.extend_from_slice(&4u32.to_le_bytes());
    ext_bad_guid.extend_from_slice(&[0, 0, 0, 0]);

    let corrupt_files = vec![
        write_raw("not_riff.wav", b"NOT_A_RIFF_FILE"),
        write_raw("trunc_header.wav", b"RIFF\x10\x00\x00\x00WAVE"),
        write_raw("bad_nan.wav", &bad_nan),
        write_raw("bad_inf.wav", &bad_inf),
        write_raw("bad_align.wav", &bad_align),
        write_raw("bad_sr.wav", &bad_sr),
        write_raw("bad_ch0.wav", &bad_ch0),
        write_raw("bad_ch9.wav", &bad_ch9),
        write_raw("bad_8bit.wav", &bad_8bit),
        write_raw("bad_32int.wav", &bad_32int),
        write_raw("bad_64float.wav", &bad_64float),
        write_raw("trunc_data.wav", &trunc_data),
        write_raw("ext_short_fmt.wav", &ext_short_fmt),
        write_raw("ext_bad_guid.wav", &ext_bad_guid),
        write_raw("empty_data.wav", &empty_data),
        write_raw("missing_data.wav", &missing_data),
        write_raw("missing_fmt.wav", &missing_fmt),
        write_raw("wrong_ext.txt", &fs::read(&valid_in).unwrap()),
    ];

    let existing = dir.join("existing.wav");
    fs::write(&existing, b"EXISTING_SENTINEL_BYTES").expect("write sentinel");
    let existing_sha = read_file_bytes(&existing);

    for bad in &corrupt_files {
        mcp_call_err(
            "restore_voice_audio",
            json!({
                "input_path": bad.to_str().unwrap(),
                "output_path": existing.to_str().unwrap(),
                "overwrite": true
            }),
        );
        assert_eq!(
            read_file_bytes(&existing),
            existing_sha,
            "corrupt input {} must not touch existing output",
            bad.display()
        );
    }

    // Invalid parameters (including short noise window even when denoise_enabled=false)
    for bad_args in [
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "unknown_key": 1 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "fft_size": 300 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "hum_frequency_hz": 55 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "noise_profile_start_sec": 0.0 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "noise_profile_end_sec": 0.05 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "noise_profile_start_sec": 0.05, "noise_profile_end_sec": 0.05 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "noise_profile_start_sec": 0.0, "noise_profile_end_sec": 0.005, "denoise_enabled": false }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "noise_profile_start_sec": 0.0, "noise_profile_end_sec": 0.005, "reduction_db": 0.0 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "noise_profile_start_sec": 0.0, "noise_profile_end_sec": 9.0 }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "output_bit_depth": "   " }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "auto_noise_floor": false }),
        json!({ "input_path": valid_in, "output_path": existing, "overwrite": true, "de_esser_low_hz": 9000.0, "de_esser_high_hz": 5000.0 }),
        json!({ "input_path": valid_in, "output_path": dir.join("out.mp3"), "overwrite": true }),
        json!({ "input_path": valid_in, "output_path": dir.join("no_ext"), "overwrite": true }),
    ] {
        mcp_call_err("restore_voice_audio", bad_args);
        assert_eq!(read_file_bytes(&existing), existing_sha);
    }

    // !overwrite on existing regular file
    mcp_call_err(
        "restore_voice_audio",
        json!({
            "input_path": valid_in.to_str().unwrap(),
            "output_path": existing.to_str().unwrap(),
            "overwrite": false
        }),
    );
    assert_eq!(read_file_bytes(&existing), existing_sha);

    // Same input/output path rejected even with overwrite: true
    mcp_call_err(
        "restore_voice_audio",
        json!({
            "input_path": valid_in.to_str().unwrap(),
            "output_path": valid_in.to_str().unwrap(),
            "overwrite": true
        }),
    );

    // Missing parent directory rejected without creating it
    let missing_dir = dir.join("does_not_exist");
    mcp_call_err(
        "restore_voice_audio",
        json!({
            "input_path": valid_in.to_str().unwrap(),
            "output_path": missing_dir.join("out.wav").to_str().unwrap()
        }),
    );
    assert!(!missing_dir.exists());

    // Symlink safety tests (Unix)
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let real_target = dir.join("target.wav");
        fs::write(&real_target, b"TARGET_SENTINEL").expect("write target");
        let real_target_sha = read_file_bytes(&real_target);

        let file_link = dir.join("link_to_target.wav");
        symlink(&real_target, &file_link).expect("file symlink");
        // !overwrite rejects file symlink
        mcp_call_err(
            "restore_voice_audio",
            json!({
                "input_path": valid_in.to_str().unwrap(),
                "output_path": file_link.to_str().unwrap(),
                "overwrite": false
            }),
        );
        assert!(fs::symlink_metadata(&file_link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(read_file_bytes(&real_target), real_target_sha);

        // overwrite: true replaces symlink entry itself without modifying symlink target
        mcp_call_ok(
            "restore_voice_audio",
            json!({
                "input_path": valid_in.to_str().unwrap(),
                "output_path": file_link.to_str().unwrap(),
                "reduction_db": 0.0,
                "overwrite": true
            }),
        );
        assert!(!fs::symlink_metadata(&file_link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(read_file_bytes(&real_target), real_target_sha);

        // Dangling symlink rejected when !overwrite, replaced atomically when overwrite: true
        let dangling = dir.join("dangling.wav");
        let dangling_target = dir.join("nonexistent_target.wav");
        symlink(&dangling_target, &dangling).expect("dangling symlink");
        mcp_call_err(
            "restore_voice_audio",
            json!({
                "input_path": valid_in.to_str().unwrap(),
                "output_path": dangling.to_str().unwrap(),
                "overwrite": false
            }),
        );
        assert!(fs::symlink_metadata(&dangling)
            .unwrap()
            .file_type()
            .is_symlink());
        mcp_call_ok(
            "restore_voice_audio",
            json!({
                "input_path": valid_in.to_str().unwrap(),
                "output_path": dangling.to_str().unwrap(),
                "reduction_db": 0.0,
                "overwrite": true
            }),
        );
        assert!(!fs::symlink_metadata(&dangling)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(!dangling_target.exists());

        // Real directory named *.wav rejected even when overwrite: true
        let real_dir = dir.join("real_dir.wav");
        fs::create_dir(&real_dir).expect("mkdir real_dir.wav");
        mcp_call_err(
            "restore_voice_audio",
            json!({
                "input_path": valid_in.to_str().unwrap(),
                "output_path": real_dir.to_str().unwrap(),
                "overwrite": true
            }),
        );

        // Symlink to input rejected even when overwrite: true
        let in_link = dir.join("input_alias.wav");
        symlink(&valid_in, &in_link).expect("input alias symlink");
        mcp_call_err(
            "restore_voice_audio",
            json!({
                "input_path": valid_in.to_str().unwrap(),
                "output_path": in_link.to_str().unwrap(),
                "overwrite": true
            }),
        );
        // Valid symlink as input_path succeeds
        let from_link_out = dir.join("from_alias.wav");
        mcp_call_ok(
            "restore_voice_audio",
            json!({
                "input_path": in_link.to_str().unwrap(),
                "output_path": from_link_out.to_str().unwrap(),
                "reduction_db": 0.0
            }),
        );
        assert!(from_link_out.exists());

        // Directory symlink named *.wav rejected even when overwrite: true
        let sub_dir = dir.join("sub_dir");
        fs::create_dir(&sub_dir).expect("mkdir");
        let dir_link = dir.join("dir_link.wav");
        symlink(&sub_dir, &dir_link).expect("dir symlink");
        mcp_call_err(
            "restore_voice_audio",
            json!({
                "input_path": valid_in.to_str().unwrap(),
                "output_path": dir_link.to_str().unwrap(),
                "overwrite": true
            }),
        );
    }

    // CLI exit codes: 2 for syntax errors, 1 for runtime/validation errors
    let bad_syntax = run_cli(&["cli", "restore-voice", "--unknown-flag"]);
    assert_eq!(bad_syntax.status.code(), Some(2));
    let missing_out = run_cli(&[
        "cli",
        "restore-voice",
        "--input",
        valid_in.to_str().unwrap(),
    ]);
    assert_eq!(missing_out.status.code(), Some(2));
    let runtime_err = run_cli(&[
        "cli",
        "restore-voice",
        "--input",
        valid_in.to_str().unwrap(),
        "--output",
        existing.to_str().unwrap(),
    ]);
    assert_eq!(runtime_err.status.code(), Some(1));
    assert_eq!(read_file_bytes(&existing), existing_sha);

    dir.assert_no_tmp_leftovers();
}
