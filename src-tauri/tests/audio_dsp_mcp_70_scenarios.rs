//! 利用者シナリオ: MCP `set_clip_audio_mix` による音声 DSP・音量オートメーション往復と厳格バリデーション (Issue #70)

use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{json, Value};
use shitateya_core::app::ShitateyaApp;
use shitateya_lib::headless::McpSession;

const SAMPLE_RATE: usize = 48_000;
const CHANNELS: usize = 2;

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_mcp_audio_dsp_70_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("scratch dir");
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn write_sine_wav(path: &Path, freq_hz: f64, duration_sec: f64, amp: f64) {
    let frames = (duration_sec * SAMPLE_RATE as f64).round() as usize;
    let data_bytes = (frames * CHANNELS * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = (SAMPLE_RATE * CHANNELS * 2) as u32;
    let block_align = (CHANNELS * 2) as u16;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes());
    out.extend_from_slice(&(CHANNELS as u16).to_le_bytes());
    out.extend_from_slice(&(SAMPLE_RATE as u32).to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for n in 0..frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let q = ((amp * (2.0 * PI * freq_hz * t).sin()).clamp(-1.0, 1.0) * 32767.0).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
        out.extend_from_slice(&q.to_le_bytes());
    }
    fs::write(path, out).expect("write wav");
}

fn call_tool(session: &McpSession<'_>, id: u64, name: &str, arguments: Value) -> Value {
    let req = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "tools/call",
        "params": {
            "name": name,
            "arguments": arguments
        }
    });
    session
        .handle_line(&req.to_string())
        .expect("tools/call must return a JSON-RPC response")
}

fn parse_tool_result(resp: &Value) -> Value {
    assert!(
        resp.get("error").is_none(),
        "unexpected JSON-RPC error: {resp}"
    );
    let result = &resp["result"];
    assert_ne!(
        result.get("isError").and_then(Value::as_bool),
        Some(true),
        "tool call failed: {resp}"
    );
    let text = result["content"][0]["text"]
        .as_str()
        .expect("tool content text");
    serde_json::from_str(text).expect("tool JSON text")
}

fn decode_media_to_f32(path: &Path) -> Vec<f32> {
    let out = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            path.to_str().expect("utf8 path"),
            "-vn",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_f32le",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .expect("ffmpeg decode");
    assert!(
        out.status.success(),
        "ffmpeg decode failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&b| f32::from_le_bytes(b))
        .collect()
}

fn rms_db_window(interleaved: &[f32], start_sec: f64, end_sec: f64) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for frame in start_frame..end_frame {
        let l = f64::from(interleaved[frame * CHANNELS]);
        let r = f64::from(interleaved[frame * CHANNELS + 1]);
        sum_sq += 0.5 * (l * l + r * r);
        count += 1;
    }
    20.0 * (sum_sq / count as f64).sqrt().max(1e-9).log10()
}

#[test]
fn scenario_mcp_set_clip_audio_mix_dsp_roundtrip_export_and_strict_validation() {
    let dir = ScratchDir::new("roundtrip");
    let project_path = dir.path("audio_dsp_mcp.sht");
    let bgm_wav = dir.path("bgm.wav");
    write_sine_wav(&bgm_wav, 440.0, 5.0, 0.5);

    let app = ShitateyaApp::new();
    let session = McpSession::new(&app);

    // 1. Create project & add audio clip via MCP
    parse_tool_result(&call_tool(
        &session,
        1,
        "create_project",
        json!({
            "project_path": project_path,
            "name": "MCP Audio DSP 70",
            "width": 160,
            "height": 90,
            "fps": 24
        }),
    ));
    parse_tool_result(&call_tool(
        &session,
        2,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "id": "clip_bgm",
            "name": "BGM",
            "source_path": bgm_wav,
            "start_ms": 0,
            "duration_ms": 5000,
            "placement_mode": "exact"
        }),
    ));

    // 2. Apply full DSP + volume automation + crossfade via MCP `set_clip_audio_mix`
    let applied = parse_tool_result(&call_tool(
        &session,
        3,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bgm",
            "audio_gain_db": -1.0,
            "volume_keyframes": [
                { "time_ms": 0, "gain_db": 0.0, "interpolation": "linear" },
                { "time_ms": 1500, "gain_db": 0.0, "interpolation": "smooth" },
                { "time_ms": 2000, "gain_db": -14.0, "interpolation": "smooth" },
                { "time_ms": 3500, "gain_db": -14.0, "interpolation": "smooth" },
                { "time_ms": 4000, "gain_db": 0.0, "interpolation": "linear" }
            ],
            "eq": {
                "enabled": true,
                "low_cut_hz": 80.0,
                "low_gain_db": -2.0,
                "mid_gain_db": 1.5,
                "high_gain_db": -1.0
            },
            "compressor": {
                "enabled": true,
                "threshold_db": -18.0,
                "ratio": 4.0,
                "attack_ms": 8.0,
                "release_ms": 100.0,
                "makeup_gain_db": 2.0
            },
            "noise_reduction": {
                "enabled": false,
                "strength": 0.5,
                "floor_db": -40.0
            },
            "crossfade_ms": 250
        }),
    ));

    let dsp = &applied["timeline"]["clip_audio_dsp"]["clip_bgm"];
    assert_eq!(dsp["volume_keyframes"].as_array().unwrap().len(), 5);
    assert_eq!(dsp["eq"]["enabled"], true);
    assert_eq!(dsp["eq"]["low_cut_hz"], 80.0);
    assert_eq!(dsp["compressor"]["enabled"], true);
    assert_eq!(dsp["crossfade_in_ms"], 250);

    // 3. Re-inspect from fresh session -> `.sht` persistence verified
    let fresh_app = ShitateyaApp::new();
    let fresh_session = McpSession::new(&fresh_app);
    let inspected = parse_tool_result(&call_tool(
        &fresh_session,
        4,
        "inspect_project",
        json!({ "project_path": project_path }),
    ));
    assert_eq!(
        inspected["timeline"]["clip_audio_dsp"]["clip_bgm"]["eq"]["mid_gain_db"],
        1.5
    );

    // 4. Export MP4 via MCP and confirm volume automation is audibly rendered into exported audio
    let has_ffmpeg = Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    if has_ffmpeg {
        let out_mp4 = dir.path("mcp_exported.mp4");
        parse_tool_result(&call_tool(
            &fresh_session,
            5,
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": out_mp4,
                "width": 160,
                "height": 90,
                "fps": 24,
                "mix_preset": "full_mix",
                "include_subtitles": false
            }),
        ));
        let pcm = decode_media_to_f32(&out_mp4);
        let pre_db = rms_db_window(&pcm, 0.5, 1.2);
        let duck_db = rms_db_window(&pcm, 2.2, 3.2);
        let post_db = rms_db_window(&pcm, 4.2, 4.7);
        assert!(
            ((duck_db - pre_db) - (-14.0)).abs() < 1.2,
            "MCP 経由の書き出し MP4 で -14 dB 音量オートメーションが反映されること (実測 {:.2} dB)",
            duck_db - pre_db
        );
        assert!(
            (post_db - pre_db).abs() < 1.2,
            "MCP 経由の書き出し MP4 で 4s 以降に音量が復帰すること (実測差 {:.2} dB)",
            post_db - pre_db
        );
    }

    // 5. Strict validation rejects unknown nested keys and out-of-range values
    let bad_eq_key = call_tool(
        &session,
        6,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bgm",
            "eq": { "enabled": true, "bass_boost": 5.0 }
        }),
    );
    assert_eq!(bad_eq_key["result"]["isError"], true);

    let bad_comp_ratio = call_tool(
        &session,
        7,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bgm",
            "compressor": { "enabled": true, "ratio": 99.0 }
        }),
    );
    assert_eq!(bad_comp_ratio["result"]["isError"], true);

    let bad_kf_dup = call_tool(
        &session,
        8,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_bgm",
            "volume_keyframes": [
                { "time_ms": 1000, "gain_db": 0.0 },
                { "time_ms": 1000, "gain_db": -6.0 }
            ]
        }),
    );
    assert_eq!(bad_kf_dup["result"]["isError"], true);
}

fn channel_rms_db(interleaved: &[f32], start_sec: f64, end_sec: f64, channel: usize) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for frame in start_frame..end_frame {
        let s = f64::from(interleaved[frame * CHANNELS + channel]);
        sum_sq += s * s;
        count += 1;
    }
    20.0 * (sum_sq / count as f64).sqrt().max(1e-9).log10()
}

fn tone_energy_db_ch(
    interleaved: &[f32],
    start_sec: f64,
    end_sec: f64,
    target_hz: f64,
    channel: usize,
) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    let n = end_frame - start_frame;
    let mut re = 0.0_f64;
    let mut im = 0.0_f64;
    let mut win_sum = 0.0_f64;
    for k in 0..n {
        let x = f64::from(interleaved[(start_frame + k) * CHANNELS + channel]);
        let w = 0.5 * (1.0 - (2.0 * PI * k as f64 / (n - 1) as f64).cos());
        let phase = 2.0 * PI * target_hz * (k as f64) / (SAMPLE_RATE as f64);
        re += x * w * phase.cos();
        im -= x * w * phase.sin();
        win_sum += w;
    }
    20.0 * (2.0 * (re * re + im * im).sqrt() / win_sum)
        .max(1e-9)
        .log10()
}

#[test]
fn scenario_mcp_set_clip_audio_mix_reverb_echo_pan_pitch_88_roundtrip_and_validation() {
    let dir = ScratchDir::new("spatial_88");
    let project_path = dir.path("spatial_88.sht");
    let sine_wav = dir.path("sine_440.wav");
    write_sine_wav(&sine_wav, 440.0, 2.0, 0.5);

    let app = ShitateyaApp::new();
    let session = McpSession::new(&app);

    // Confirm exact 153 MCP tools (150 catalog + 3 discovery meta-tools) in full exposure mode
    let full_session = McpSession::with_exposure(
        &app,
        shitateya_core::features::agent_bridge::domain::McpToolExposureConfig::full(),
    );
    let tools_resp = full_session
        .handle_line(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)
        .expect("tools/list");
    assert_eq!(
        tools_resp["result"]["tools"].as_array().unwrap().len(),
        153,
        "full モードの MCP ツール数は厳密に 153 個（カタログ 150 + メタツール 3）であること"
    );

    parse_tool_result(&call_tool(
        &session,
        2,
        "create_project",
        json!({
            "project_path": project_path,
            "name": "MCP Spatial Pitch 88",
            "width": 160,
            "height": 90,
            "fps": 24
        }),
    ));
    parse_tool_result(&call_tool(
        &session,
        3,
        "add_timeline_clip",
        json!({
            "project_path": project_path,
            "track_id": "a_bgm",
            "id": "clip_spatial",
            "name": "SpatialTone",
            "source_path": sine_wav,
            "start_ms": 0,
            "duration_ms": 2000,
            "placement_mode": "exact"
        }),
    ));

    // 1. Apply reverb + echo + pan_keyframes + pitch_semitones via MCP `set_clip_audio_mix`
    let applied = parse_tool_result(&call_tool(
        &session,
        4,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_spatial",
            "reverb": {
                "enabled": false,
                "preset": "hall",
                "wet_mix": 0.45,
                "decay_sec": 1.5,
                "damping": 0.4,
                "pre_delay_ms": 15.0
            },
            "echo": {
                "enabled": false,
                "delay_ms": 250.0,
                "feedback": 0.4,
                "wet_mix": 0.5,
                "ping_pong": true
            },
            "pan_keyframes": [
                { "offset_ms": 0, "pan": -1.0, "easing": "linear" },
                { "offset_ms": 2000, "pan": 1.0, "easing": "linear" }
            ],
            "pitch_semitones": 12.0
        }),
    ));

    let dsp = &applied["timeline"]["clip_audio_dsp"]["clip_spatial"];
    assert_eq!(dsp["reverb"]["preset"], "hall");
    assert_eq!(dsp["echo"]["ping_pong"], true);
    assert_eq!(dsp["pan_keyframes"].as_array().unwrap().len(), 2);
    assert_eq!(dsp["pitch_semitones"], 12.0);

    // 2. Fresh session reloads `.sht` with all new fields intact
    let fresh_app = ShitateyaApp::new();
    let fresh_session = McpSession::new(&fresh_app);
    let inspected = parse_tool_result(&call_tool(
        &fresh_session,
        5,
        "inspect_project",
        json!({ "project_path": project_path }),
    ));
    let persisted = &inspected["timeline"]["clip_audio_dsp"]["clip_spatial"];
    assert_eq!(persisted["reverb"]["preset"], "hall");
    assert_eq!(persisted["echo"]["delay_ms"], 250.0);
    assert_eq!(persisted["pan_keyframes"][0]["pan"], -1.0);
    assert_eq!(persisted["pan_keyframes"][1]["pan"], 1.0);
    assert_eq!(persisted["pitch_semitones"], 12.0);

    // 3. Export MP4 via MCP and verify pan automation + +12st pitch shift numerically
    let has_ffmpeg = Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success());
    if has_ffmpeg {
        let out_mp4 = dir.path("mcp_spatial_pitch.mp4");
        parse_tool_result(&call_tool(
            &fresh_session,
            6,
            "export_video",
            json!({
                "project_path": project_path,
                "output_path": out_mp4,
                "width": 160,
                "height": 90,
                "fps": 24,
                "mix_preset": "full_mix",
                "include_subtitles": false
            }),
        ));
        let pcm = decode_media_to_f32(&out_mp4);
        let l_start = channel_rms_db(&pcm, 0.05, 0.15, 0);
        let r_start = channel_rms_db(&pcm, 0.05, 0.15, 1);
        let l_end = channel_rms_db(&pcm, 1.85, 1.95, 0);
        let r_end = channel_rms_db(&pcm, 1.85, 1.95, 1);
        assert!(
            l_start - r_start >= 18.0,
            "MCP 書き出し MP4 で t=0.1s が左優勢であること (L={l_start:.2}, R={r_start:.2})"
        );
        assert!(
            r_end - l_end >= 18.0,
            "MCP 書き出し MP4 で t=1.9s が右優勢であること (L={l_end:.2}, R={r_end:.2})"
        );
        let e880 = tone_energy_db_ch(&pcm, 0.3, 1.2, 880.0, 0);
        let e440 = tone_energy_db_ch(&pcm, 0.3, 1.2, 440.0, 0);
        assert!(
            e880 - e440 >= 20.0,
            "MCP 書き出し MP4 で 440Hz→880Hz (+12st) ピッチシフトが反映されること (880Hz={e880:.2} dB, 440Hz={e440:.2} dB)"
        );
    }

    // 4. Strict nested validation with "did you mean" hints and range checks
    let bad_reverb_key = call_tool(
        &session,
        7,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_spatial",
            "reverb": { "enabled": true, "wetmix": 0.4 }
        }),
    );
    assert_eq!(bad_reverb_key["result"]["isError"], true);
    let reverb_err = bad_reverb_key["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        reverb_err.contains("did you mean") && reverb_err.contains("wet_mix"),
        "reverb 未知キーで did you mean ヒントが出ること: {reverb_err}"
    );

    let bad_reverb_preset = call_tool(
        &session,
        8,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_spatial",
            "reverb": { "enabled": true, "preset": "cathedral" }
        }),
    );
    assert_eq!(bad_reverb_preset["result"]["isError"], true);

    let bad_echo_key = call_tool(
        &session,
        9,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_spatial",
            "echo": { "enabled": true, "pingpong": true }
        }),
    );
    assert_eq!(bad_echo_key["result"]["isError"], true);
    let echo_err = bad_echo_key["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        echo_err.contains("did you mean") && echo_err.contains("ping_pong"),
        "echo 未知キーで did you mean ヒントが出ること: {echo_err}"
    );

    let bad_echo_fb = call_tool(
        &session,
        10,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_spatial",
            "echo": { "enabled": true, "feedback": 0.99 }
        }),
    );
    assert_eq!(bad_echo_fb["result"]["isError"], true);

    let bad_pan_key = call_tool(
        &session,
        11,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_spatial",
            "pan_keyframes": [{ "offset": 0, "pan": -1.0 }]
        }),
    );
    assert_eq!(bad_pan_key["result"]["isError"], true);
    let pan_err = bad_pan_key["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or("");
    assert!(
        pan_err.contains("did you mean") && pan_err.contains("offset_ms"),
        "pan_keyframes 未知キーで did you mean ヒントが出ること: {pan_err}"
    );

    let bad_pitch = call_tool(
        &session,
        12,
        "set_clip_audio_mix",
        json!({
            "project_path": project_path,
            "clip_id": "clip_spatial",
            "pitch_semitones": 15.0
        }),
    );
    assert_eq!(bad_pitch["result"]["isError"], true);
}
