//! 利用者シナリオ: Pure-Rust ステレオリバーブ・ピンポンエコー・パンオートメーション・ピッチシフト (Issue #88)
//!
//! 検証するクローズ条件（確認再生 PCM チャンクと書き出し MP4 の両方で数値計測）:
//! 1. ステレオ Schroeder/Freeverb アルゴリズミックリバーブ（`reverb`）:
//!    200ms の短いバースト＋1.5s 無音に対し、`wet_mix=0.45, decay_sec=1.5` で
//!    無音区間 `t=0.3..1.0s` に `RMS >= -36 dBFS` の滑らかな残響エネルギーが残り、
//!    `0.3..0.6s` から `0.6..1.0s` へ単調減衰すること（確認再生・MP4 一致＋ステレオ広がり）。
//! 2. ステレオ／ピンポンエコー（`echo`）:
//!    `t=0.1s` の左チャネル短インパルスに対し、`delay_ms=250.0, feedback=0.4, ping_pong=true` で
//!    `t≈0.35s` に反対チャネル（右）の明確な第1エコー、`t≈0.60s` に左へ跳ね返る第2エコーが生じること。
//! 3. 時間変化する定電力ステレオパンオートメーション（`pan_keyframes`）:
//!    `t=0s: -1.0 (L)` → `t=2s: +1.0 (R)` のパン変化で、
//!    `t≈0.1s` で L が R を `>= 18 dB` 上回り、`t≈1.0s` で `|L - R| <= 1 dB`、
//!    `t≈1.9s` で R が L を `>= 18 dB` 上回り、定電力特性を保つこと。
//! 4. 尺維持 Pure-Rust ピッチシフト（`pitch_semitones`）:
//!    `440 Hz` 純音を `+12.0` 半音（および `+7.0` 半音）シフトしてもクリップ尺が完全維持され、
//!    確認再生 PCM と書き出し MP4 の双方で支配的スペクトルピークが `880 Hz ± 20 Hz`
//!    （`+7.0` 半音では `659.25 Hz ± 20 Hz`）へ移動すること。
//! 5. `.sht` の後方互換永続化、クリップ分割時の `pan_keyframes`・空間 DSP 継承、Undo/Redo が成立すること。

use std::collections::HashMap;
use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use shitateya_core::app::ShitateyaApp;
use shitateya_core::features::project::domain::CanvasSpec;
use shitateya_core::features::timeline::domain::{
    decode_audio_chunk_binary, encode_audio_chunk_binary, mix_audio_window, AudioEchoSpec,
    AudioMixPlan, AudioMixPreset, AudioPanKeyframe, AudioReverbSpec, ClipAudioDspSpec,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, DecodedClipAudio, TimelineClip,
    TimelineSequence, VideoExportSpec, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE,
    DEFAULT_PREVIEW_CHUNK_FRAMES,
};

const SAMPLE_RATE: usize = AUDIO_SAMPLE_RATE as usize;
const CHANNELS: usize = AUDIO_CHANNELS;

static DIR_SEQ: AtomicU32 = AtomicU32::new(1);

struct ScratchDir {
    root: PathBuf,
}

impl ScratchDir {
    fn new(label: &str) -> Self {
        let seq = DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "shitateya_audio_88_{label}_{}_{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&root).expect("scratch dir created");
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

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .is_ok_and(|out| out.status.success())
}

fn write_stereo_wav_f32(path: &Path, interleaved: &[f32]) {
    let num_samples = interleaved.len();
    let data_bytes = (num_samples * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = AUDIO_SAMPLE_RATE * (CHANNELS as u32) * 2;
    let block_align = (CHANNELS as u16) * 2;

    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes());
    out.extend_from_slice(&(CHANNELS as u16).to_le_bytes());
    out.extend_from_slice(&AUDIO_SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &sample in interleaved {
        let q = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
    }
    fs::write(path, out).expect("write wav");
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

fn new_audio_clip(
    id: &str,
    name: &str,
    source_path: &Path,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: id.to_string(),
        name: name.to_string(),
        source_path: source_path.to_string_lossy().to_string(),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn export_spec(output_path: &Path) -> VideoExportSpec {
    VideoExportSpec {
        output_path: output_path.to_string_lossy().to_string(),
        width: 160,
        height: 90,
        fps: 24,
        mix_preset: AudioMixPreset::FullMix,
        include_subtitles: false,
    }
}

fn create_test_project(app: &ShitateyaApp, name: &str) -> String {
    app.create_project(
        name.to_string(),
        CanvasSpec {
            width: 160,
            height: 90,
            fps: 24,
            background_hex: "#000000".to_string(),
        },
        "gui",
    )
    .expect("create project")
    .document
    .id
}

fn stitch_preview_chunks(app: &ShitateyaApp, project_id: &str, total_frames: usize) -> Vec<f32> {
    let mut stitched = Vec::with_capacity(total_frames * CHANNELS);
    let mut cursor = 0_usize;
    while cursor < total_frames {
        let take = DEFAULT_PREVIEW_CHUNK_FRAMES.min(total_frames - cursor);
        let chunk = app
            .render_timeline_audio_chunk(project_id, cursor as u64, take, None)
            .expect("render preview chunk");
        let wire = encode_audio_chunk_binary(&chunk);
        let decoded = decode_audio_chunk_binary(&wire).expect("decode SHAU chunk");
        assert_eq!(decoded.frame_count, take);
        stitched.extend_from_slice(&decoded.samples);
        cursor += take;
    }
    stitched
}

fn rms_db_window(interleaved: &[f32], start_sec: f64, end_sec: f64) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    assert!(end_frame > start_frame, "non-empty measurement window");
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

fn channel_rms_db(interleaved: &[f32], start_sec: f64, end_sec: f64, channel: usize) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    assert!(end_frame > start_frame, "non-empty measurement window");
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for frame in start_frame..end_frame {
        let s = f64::from(interleaved[frame * CHANNELS + channel]);
        sum_sq += s * s;
        count += 1;
    }
    20.0 * (sum_sq / count as f64).sqrt().max(1e-9).log10()
}

fn side_rms_db(interleaved: &[f32], start_sec: f64, end_sec: f64) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    assert!(end_frame > start_frame);
    let mut sum_sq = 0.0_f64;
    let mut count = 0_usize;
    for frame in start_frame..end_frame {
        let l = f64::from(interleaved[frame * CHANNELS]);
        let r = f64::from(interleaved[frame * CHANNELS + 1]);
        let side = 0.5 * (l - r);
        sum_sq += side * side;
        count += 1;
    }
    20.0 * (sum_sq / count as f64).sqrt().max(1e-9).log10()
}

/// Computes Hann-windowed narrowband DFT magnitude (dB) at `target_hz` on the Left channel.
fn tone_energy_db(interleaved: &[f32], start_sec: f64, end_sec: f64, target_hz: f64) -> f64 {
    let start_frame = (start_sec * SAMPLE_RATE as f64).round() as usize;
    let end_frame = (end_sec * SAMPLE_RATE as f64)
        .round()
        .min((interleaved.len() / CHANNELS) as f64) as usize;
    let n = end_frame - start_frame;
    assert!(n > 64);

    let mut re = 0.0_f64;
    let mut im = 0.0_f64;
    let mut win_sum = 0.0_f64;
    for k in 0..n {
        let x = f64::from(interleaved[(start_frame + k) * CHANNELS]);
        let w = 0.5 * (1.0 - (2.0 * PI * k as f64 / (n - 1) as f64).cos());
        let phase = 2.0 * PI * target_hz * (k as f64) / (SAMPLE_RATE as f64);
        re += x * w * phase.cos();
        im -= x * w * phase.sin();
        win_sum += w;
    }
    let mag = 2.0 * (re * re + im * im).sqrt() / win_sum;
    20.0 * mag.max(1e-9).log10()
}

/// Finds the dominant spectral peak frequency in `[min_hz, max_hz]` via coarse-to-fine DFT sweep.
fn dominant_frequency_hz(
    interleaved: &[f32],
    start_sec: f64,
    end_sec: f64,
    min_hz: f64,
    max_hz: f64,
) -> (f64, f64) {
    let mut best_hz = min_hz;
    let mut best_db = f64::NEG_INFINITY;
    let mut f = min_hz;
    while f <= max_hz {
        let db = tone_energy_db(interleaved, start_sec, end_sec, f);
        if db > best_db {
            best_db = db;
            best_hz = f;
        }
        f += 10.0;
    }
    let refine_lo = (best_hz - 12.0).max(min_hz);
    let refine_hi = (best_hz + 12.0).min(max_hz);
    f = refine_lo;
    while f <= refine_hi {
        let db = tone_energy_db(interleaved, start_sec, end_sec, f);
        if db > best_db {
            best_db = db;
            best_hz = f;
        }
        f += 1.0;
    }
    (best_hz, best_db)
}

#[test]
fn scenario_1_stereo_algorithmic_reverb_tail_decay_and_width_preview_and_mp4() {
    let dir = ScratchDir::new("reverb");
    let total_sec = 1.7_f64;
    let total_frames = (total_sec * SAMPLE_RATE as f64).round() as usize;
    let burst_frames = (0.200 * SAMPLE_RATE as f64).round() as usize;

    // 200ms harmonic burst followed by 1.5s silence
    let mut burst_pcm = vec![0.0_f32; total_frames * CHANNELS];
    for n in 0..burst_frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let env = (n as f64 / 240.0).min(1.0) * ((burst_frames - 1 - n) as f64 / 240.0).min(1.0);
        let s = (env * (0.45 * (2.0 * PI * 440.0 * t).sin() + 0.25 * (2.0 * PI * 880.0 * t).sin()))
            as f32;
        burst_pcm[n * CHANNELS] = s;
        burst_pcm[n * CHANNELS + 1] = s;
    }
    let wav_path = dir.path("burst_silence.wav");
    write_stereo_wav_f32(&wav_path, &burst_pcm);

    // Pure-Rust check across all 4 presets
    for preset in ["room", "hall", "plate", "ambient"] {
        let mut seq = TimelineSequence::default_studio_layout("proj_rev".to_string(), 160, 90, 24);
        seq.tracks
            .iter_mut()
            .find(|t| t.id == "a_sfx")
            .unwrap()
            .clips
            .push(new_audio_clip("burst", "Burst", &wav_path, 0, 1_700));
        seq.set_clip_audio_dsp(
            "burst",
            ClipAudioDspSpec {
                reverb: AudioReverbSpec {
                    enabled: true,
                    preset: preset.to_string(),
                    wet_mix: 0.45,
                    decay_sec: 1.5,
                    damping: 0.35,
                    pre_delay_ms: 15.0,
                },
                ..Default::default()
            },
        )
        .expect("set reverb preset");
        let mut decoded = HashMap::new();
        decoded.insert(
            "burst".to_string(),
            Arc::new(DecodedClipAudio::from_interleaved(burst_pcm.clone())),
        );
        let plan = AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix);
        let rendered = mix_audio_window(&plan, &decoded, 0, total_frames);
        let tail_rms = rms_db_window(&rendered.samples, 0.3, 1.0);
        let early_rms = rms_db_window(&rendered.samples, 0.3, 0.6);
        let late_rms = rms_db_window(&rendered.samples, 0.6, 1.0);
        let side_db = side_rms_db(&rendered.samples, 0.3, 1.0);
        assert!(
            tail_rms >= -36.0,
            "preset={preset}: 残響テール t=0.3..1.0s が -36 dBFS 以上であること (実測 {tail_rms:.2} dBFS)"
        );
        assert!(
            early_rms > late_rms + 3.0,
            "preset={preset}: 残響テールが 0.3..0.6s ({early_rms:.2} dBFS) から 0.6..1.0s ({late_rms:.2} dBFS) へ単調減衰すること"
        );
        assert!(
            side_db > -50.0,
            "preset={preset}: 左右非相関タップによるステレオ広がり成分が存在すること (side={side_db:.2} dBFS)"
        );
    }

    if !ffmpeg_available() {
        return;
    }

    // End-to-end App preview chunks vs exported MP4 parity
    let app = ShitateyaApp::new();
    let project_id = create_test_project(&app, "Reverb Parity 88");
    app.add_timeline_clip(
        &project_id,
        "a_sfx",
        new_audio_clip("burst_clip", "Burst", &wav_path, 0, 1_700),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip");
    app.set_clip_audio_dsp(
        &project_id,
        "burst_clip",
        ClipAudioDspSpec {
            reverb: AudioReverbSpec {
                enabled: true,
                preset: "hall".to_string(),
                wet_mix: 0.45,
                decay_sec: 1.5,
                damping: 0.35,
                pre_delay_ms: 15.0,
            },
            ..Default::default()
        },
        "gui",
    )
    .expect("set reverb");

    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("export pcm");
    let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        preview_pcm, export_pcm.samples,
        "リバーブ有効時に 2048 フレーム分割確認再生と書き出し前 PCM がビット完全一致すること"
    );

    let prev_tail = rms_db_window(&preview_pcm, 0.3, 1.0);
    let prev_early = rms_db_window(&preview_pcm, 0.3, 0.6);
    let prev_late = rms_db_window(&preview_pcm, 0.6, 1.0);
    assert!(prev_tail >= -36.0, "preview tail={prev_tail:.2} dBFS");
    assert!(
        prev_early > prev_late + 3.0,
        "preview monotonic decay: {prev_early:.2} -> {prev_late:.2} dBFS"
    );

    let mp4 = dir.path("reverb_hall.mp4");
    let outcome = app
        .export_video(&project_id, &export_spec(&mp4))
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);
    let mp4_pcm = decode_media_to_f32(&mp4);
    let mp4_tail = rms_db_window(&mp4_pcm, 0.3, 1.0);
    let mp4_early = rms_db_window(&mp4_pcm, 0.3, 0.6);
    let mp4_late = rms_db_window(&mp4_pcm, 0.6, 1.0);
    let mp4_side = side_rms_db(&mp4_pcm, 0.3, 1.0);
    assert!(
        mp4_tail >= -36.0,
        "書き出し MP4 の残響テール t=0.3..1.0s が -36 dBFS 以上であること (実測 {mp4_tail:.2} dBFS)"
    );
    assert!(
        mp4_early > mp4_late + 3.0,
        "書き出し MP4 でも 0.3..0.6s ({mp4_early:.2} dBFS) から 0.6..1.0s ({mp4_late:.2} dBFS) へ単調減衰すること"
    );
    assert!(
        mp4_side > -50.0,
        "書き出し MP4 でもステレオ残響幅が保持されること (side={mp4_side:.2} dBFS)"
    );
    eprintln!(
        "[METRICS:reverb] preview_tail={prev_tail:.2} dBFS ({prev_early:.2} -> {prev_late:.2}), mp4_tail={mp4_tail:.2} dBFS ({mp4_early:.2} -> {mp4_late:.2}), mp4_side={mp4_side:.2} dBFS"
    );
}

#[test]
fn scenario_2_stereo_ping_pong_echo_taps_preview_and_mp4() {
    let dir = ScratchDir::new("echo");
    let total_sec = 1.2_f64;
    let total_frames = (total_sec * SAMPLE_RATE as f64).round() as usize;
    let start_impulse = (0.100 * SAMPLE_RATE as f64).round() as usize;
    let impulse_len = (0.040 * SAMPLE_RATE as f64).round() as usize;

    // 40ms Left-channel-only impulse at t=0.10s..0.14s
    let mut impulse_pcm = vec![0.0_f32; total_frames * CHANNELS];
    for i in 0..impulse_len {
        let t = i as f64 / SAMPLE_RATE as f64;
        let env = (i as f64 / 96.0).min(1.0) * ((impulse_len - 1 - i) as f64 / 96.0).min(1.0);
        let s = (0.75 * env * (2.0 * PI * 1_000.0 * t).sin()) as f32;
        impulse_pcm[(start_impulse + i) * CHANNELS] = s; // Left only
        impulse_pcm[(start_impulse + i) * CHANNELS + 1] = 0.0;
    }
    let wav_path = dir.path("impulse_left.wav");
    write_stereo_wav_f32(&wav_path, &impulse_pcm);

    if !ffmpeg_available() {
        return;
    }

    let app = ShitateyaApp::new();
    let project_id = create_test_project(&app, "PingPong Echo 88");
    app.add_timeline_clip(
        &project_id,
        "a_sfx",
        new_audio_clip("echo_clip", "Impulse", &wav_path, 0, 1_200),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip");
    app.set_clip_audio_dsp(
        &project_id,
        "echo_clip",
        ClipAudioDspSpec {
            echo: AudioEchoSpec {
                enabled: true,
                delay_ms: 250.0,
                feedback: 0.4,
                wet_mix: 0.5,
                ping_pong: true,
            },
            ..Default::default()
        },
        "gui",
    )
    .expect("set echo");

    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("export pcm");
    let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        preview_pcm, export_pcm.samples,
        "ピンポンエコー有効時に確認再生と書き出し前 PCM がビット完全一致すること"
    );

    let mp4 = dir.path("echo_pingpong.mp4");
    let outcome = app
        .export_video(&project_id, &export_spec(&mp4))
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);
    let mp4_pcm = decode_media_to_f32(&mp4);

    for (label, pcm) in [("preview", &preview_pcm), ("mp4", &mp4_pcm)] {
        let dry_l = channel_rms_db(pcm, 0.102, 0.138, 0);
        let dry_r = channel_rms_db(pcm, 0.102, 0.138, 1);
        let tap1_l = channel_rms_db(pcm, 0.352, 0.388, 0);
        let tap1_r = channel_rms_db(pcm, 0.352, 0.388, 1);
        let tap2_l = channel_rms_db(pcm, 0.602, 0.638, 0);
        let tap2_r = channel_rms_db(pcm, 0.602, 0.638, 1);
        let gap_rms = rms_db_window(pcm, 0.20, 0.30);

        assert!(
            dry_l > dry_r + 18.0,
            "{label}: 原音 t=0.10s が左チャネル優勢であること (L={dry_l:.2}, R={dry_r:.2})"
        );
        assert!(
            tap1_r > -20.0 && tap1_r > tap1_l + 18.0,
            "{label}: 第1ピンポンエコー t≈0.35s が反対チャネル(右)に明瞭に現れること (L={tap1_l:.2}, R={tap1_r:.2})"
        );
        assert!(
            tap2_l > -30.0 && tap2_l > tap2_r + 18.0,
            "{label}: 第2ピンポンエコー t≈0.60s が左へ跳ね返ること (L={tap2_l:.2}, R={tap2_r:.2})"
        );
        let tap_decay_db = tap2_l - tap1_r;
        assert!(
            (tap_decay_db - (-7.96)).abs() < 1.5,
            "{label}: feedback=0.4 による第2タップ減衰が約 -8.0 dB であること (実測 {tap_decay_db:.2} dB)"
        );
        assert!(
            gap_rms < -45.0,
            "{label}: タップ間 t=0.20..0.30s が静かであること (実測 {gap_rms:.2} dBFS)"
        );
        eprintln!(
            "[METRICS:echo:{label}] dry(L={dry_l:.2},R={dry_r:.2}) tap1@0.35s(L={tap1_l:.2},R={tap1_r:.2}) tap2@0.60s(L={tap2_l:.2},R={tap2_r:.2}) decay={tap_decay_db:.2} dB"
        );
    }
}

#[test]
fn scenario_3_constant_power_pan_automation_preview_and_mp4() {
    let dir = ScratchDir::new("pan");
    let total_frames = 2 * SAMPLE_RATE;
    let mut sine_pcm = Vec::with_capacity(total_frames * CHANNELS);
    for n in 0..total_frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let s = (0.5 * (2.0 * PI * 440.0 * t).sin()) as f32;
        sine_pcm.push(s);
        sine_pcm.push(s);
    }
    let wav_path = dir.path("center_440.wav");
    write_stereo_wav_f32(&wav_path, &sine_pcm);

    if !ffmpeg_available() {
        return;
    }

    let app = ShitateyaApp::new();
    let project_id = create_test_project(&app, "Pan Automation 88");
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        new_audio_clip("pan_clip", "PanSine", &wav_path, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip");
    app.set_clip_audio_dsp(
        &project_id,
        "pan_clip",
        ClipAudioDspSpec {
            pan_keyframes: vec![
                AudioPanKeyframe::linear(0, -1.0),
                AudioPanKeyframe::linear(2_000, 1.0),
            ],
            ..Default::default()
        },
        "gui",
    )
    .expect("set pan keyframes");

    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("export pcm");
    let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        preview_pcm, export_pcm.samples,
        "パンオートメーション有効時に確認再生と書き出し前 PCM がビット完全一致すること"
    );

    let mp4 = dir.path("pan_sweep.mp4");
    let outcome = app
        .export_video(&project_id, &export_spec(&mp4))
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);
    let mp4_pcm = decode_media_to_f32(&mp4);

    for (label, pcm) in [("preview", &preview_pcm), ("mp4", &mp4_pcm)] {
        let l_start = channel_rms_db(pcm, 0.05, 0.15, 0);
        let r_start = channel_rms_db(pcm, 0.05, 0.15, 1);
        let l_mid = channel_rms_db(pcm, 0.95, 1.05, 0);
        let r_mid = channel_rms_db(pcm, 0.95, 1.05, 1);
        let l_end = channel_rms_db(pcm, 1.85, 1.95, 0);
        let r_end = channel_rms_db(pcm, 1.85, 1.95, 1);

        let diff_start = l_start - r_start;
        let diff_mid = (l_mid - r_mid).abs();
        let diff_end = r_end - l_end;

        assert!(
            diff_start >= 18.0,
            "{label}: t=0.1s で L が R を 18 dB 以上上回ること (実測 L-R={diff_start:.2} dB)"
        );
        assert!(
            diff_mid <= 1.0,
            "{label}: t=1.0s で L≈R (±1 dB 以内) であること (実測 |L-R|={diff_mid:.2} dB)"
        );
        assert!(
            diff_end >= 18.0,
            "{label}: t=1.9s で R が L を 18 dB 以上上回ること (実測 R-L={diff_end:.2} dB)"
        );

        let pwr_start = rms_db_window(pcm, 0.05, 0.15);
        let pwr_mid = rms_db_window(pcm, 0.95, 1.05);
        let pwr_end = rms_db_window(pcm, 1.85, 1.95);
        assert!(
            (pwr_start - pwr_mid).abs() < 1.0 && (pwr_end - pwr_mid).abs() < 1.0,
            "{label}: 定電力パン則により総パワーが一定であること ({pwr_start:.2}, {pwr_mid:.2}, {pwr_end:.2} dBFS)"
        );
        eprintln!(
            "[METRICS:pan:{label}] t=0.1s(L-R={diff_start:+.2} dB) t=1.0s(|L-R|={diff_mid:.2} dB) t=1.9s(R-L={diff_end:+.2} dB) power=({pwr_start:.2}, {pwr_mid:.2}, {pwr_end:.2} dBFS)"
        );
    }
}

#[test]
fn scenario_4_duration_preserving_pitch_shift_preview_and_mp4() {
    let dir = ScratchDir::new("pitch");
    let total_frames = 2 * SAMPLE_RATE;
    let mut sine_pcm = Vec::with_capacity(total_frames * CHANNELS);
    for n in 0..total_frames {
        let t = n as f64 / SAMPLE_RATE as f64;
        let s = (0.5 * (2.0 * PI * 440.0 * t).sin()) as f32;
        sine_pcm.push(s);
        sine_pcm.push(s);
    }
    let wav_path = dir.path("sine_440.wav");
    write_stereo_wav_f32(&wav_path, &sine_pcm);

    // Pure-Rust verify +7 semitones (440 Hz -> 659.25 Hz) and -12 semitones (440 Hz -> 220 Hz)
    for (semitones, expected_hz) in [(7.0_f32, 659.255_f64), (-12.0_f32, 220.0_f64)] {
        let mut seq = TimelineSequence::default_studio_layout("proj_p".to_string(), 160, 90, 24);
        seq.tracks
            .iter_mut()
            .find(|t| t.id == "a_bgm")
            .unwrap()
            .clips
            .push(new_audio_clip("pclip", "Sine", &wav_path, 0, 2_000));
        seq.set_clip_audio_dsp(
            "pclip",
            ClipAudioDspSpec {
                pitch_semitones: semitones,
                ..Default::default()
            },
        )
        .expect("set pitch");
        let mut decoded = HashMap::new();
        decoded.insert(
            "pclip".to_string(),
            Arc::new(DecodedClipAudio::from_interleaved(sine_pcm.clone())),
        );
        let plan = AudioMixPlan::from_sequence(&seq, AudioMixPreset::FullMix);
        let out = mix_audio_window(&plan, &decoded, 0, total_frames);
        assert_eq!(out.frame_count, total_frames, "尺が完全維持されること");
        let (peak_hz, peak_db) = dominant_frequency_hz(&out.samples, 0.25, 1.75, 150.0, 1_100.0);
        assert!(
            (peak_hz - expected_hz).abs() <= 20.0,
            "pitch={semitones:+.1}st: 支配的ピークが {expected_hz:.1} Hz ±20 Hz であること (実測 {peak_hz:.1} Hz, {peak_db:.2} dB)"
        );
    }

    if !ffmpeg_available() {
        return;
    }

    // End-to-end +12.0 semitones (440 Hz -> 880 Hz) in preview PCM & exported MP4
    let app = ShitateyaApp::new();
    let project_id = create_test_project(&app, "Pitch Shift 88");
    app.add_timeline_clip(
        &project_id,
        "a_bgm",
        new_audio_clip("pitch_clip", "Sine440", &wav_path, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip");
    app.set_clip_audio_dsp(
        &project_id,
        "pitch_clip",
        ClipAudioDspSpec {
            pitch_semitones: 12.0,
            ..Default::default()
        },
        "gui",
    )
    .expect("set +12st pitch");

    let export_pcm = app
        .render_export_audio_pcm(&project_id, AudioMixPreset::FullMix)
        .expect("export pcm");
    assert_eq!(
        export_pcm.frame_count, total_frames,
        "書き出し前 PCM の総フレーム数（尺）が完全維持されること"
    );
    let preview_pcm = stitch_preview_chunks(&app, &project_id, export_pcm.frame_count);
    assert_eq!(
        preview_pcm, export_pcm.samples,
        "ピッチシフト有効時に確認再生と書き出し前 PCM がビット完全一致すること"
    );

    let mp4 = dir.path("pitch_up_12st.mp4");
    let outcome = app
        .export_video(&project_id, &export_spec(&mp4))
        .expect("export mp4");
    assert!(outcome.executed_ffmpeg);
    let mp4_pcm = decode_media_to_f32(&mp4);
    let mp4_frames = mp4_pcm.len() / CHANNELS;
    assert!(
        (mp4_frames as i64 - total_frames as i64).abs() <= 4_800,
        "書き出し MP4 の尺が 2.0s に保たれること (frames={mp4_frames})"
    );

    for (label, pcm) in [("preview", &preview_pcm), ("mp4", &mp4_pcm)] {
        let (peak_hz, peak_db) = dominant_frequency_hz(pcm, 0.25, 1.75, 200.0, 1_100.0);
        let orig_440_db = tone_energy_db(pcm, 0.25, 1.75, 440.0);
        assert!(
            (peak_hz - 880.0).abs() <= 20.0,
            "{label}: +12st ピッチシフトで支配的ピークが 880 Hz ±20 Hz になること (実測 {peak_hz:.1} Hz, {peak_db:.2} dB)"
        );
        assert!(
            peak_db - orig_440_db >= 20.0,
            "{label}: 原音 440 Hz ({orig_440_db:.2} dB) に対し 880 Hz ({peak_db:.2} dB) が 20 dB 以上優勢であること"
        );
        eprintln!(
            "[METRICS:pitch:{label}] peak={peak_hz:.1} Hz ({peak_db:.2} dB), residual_440={orig_440_db:.2} dB, frames={}",
            pcm.len() / CHANNELS
        );
    }
}

#[test]
fn scenario_5_persistence_backwards_compat_split_and_undo_redo() {
    let dir = ScratchDir::new("persist");
    let wav_path = dir.path("voice.wav");
    write_stereo_wav_f32(&wav_path, &vec![0.0_f32; 2 * SAMPLE_RATE * CHANNELS]);
    let sht_path = dir.path("spatial_dsp.sht");

    let app = ShitateyaApp::new();
    let project_id = create_test_project(&app, "Spatial Persist 88");
    app.add_timeline_clip(
        &project_id,
        "a_ambient",
        new_audio_clip("voice_1", "Voice", &wav_path, 0, 2_000),
        ClipPlacementMode::Exact,
        "gui",
    )
    .expect("add clip");

    let expected_dsp = ClipAudioDspSpec {
        reverb: AudioReverbSpec {
            enabled: true,
            preset: "plate".to_string(),
            wet_mix: 0.35,
            decay_sec: 1.8,
            damping: 0.4,
            pre_delay_ms: 20.0,
        },
        echo: AudioEchoSpec {
            enabled: true,
            delay_ms: 300.0,
            feedback: 0.45,
            wet_mix: 0.3,
            ping_pong: true,
        },
        pan_keyframes: vec![
            AudioPanKeyframe::linear(0, -0.8),
            AudioPanKeyframe::smooth(1_000, 0.0),
            AudioPanKeyframe::linear(2_000, 0.8),
        ],
        pitch_semitones: -3.5,
        ..Default::default()
    };

    app.set_clip_audio_dsp(&project_id, "voice_1", expected_dsp.clone(), "gui")
        .expect("set spatial dsp");
    app.save_project_to_path(&project_id, sht_path.to_str().unwrap())
        .expect("save sht");

    // 1. Fresh app loads `.sht` with exact spatial DSP round-trip
    let fresh = ShitateyaApp::new();
    let loaded = fresh
        .open_project_from_path(sht_path.to_str().unwrap(), "gui")
        .expect("reopen sht");
    let loaded_tl = fresh.get_timeline(&loaded.document.id).expect("timeline");
    assert_eq!(loaded_tl.clip_audio_dsp("voice_1"), expected_dsp);

    // 2. Backwards-compatible load of legacy ClipAudioDspSpec JSON without new fields
    let legacy_json = r#"{"eq":{"enabled":true,"low_gain_db":2.0,"mid_gain_db":0.0,"high_gain_db":0.0},"crossfade_in_ms":100}"#;
    let parsed_legacy: ClipAudioDspSpec =
        serde_json::from_str(legacy_json).expect("legacy json parses cleanly");
    assert!(parsed_legacy.reverb.is_default());
    assert!(parsed_legacy.echo.is_default());
    assert!(parsed_legacy.pan_keyframes.is_empty());
    assert_eq!(parsed_legacy.pitch_semitones, 0.0);

    // 3. Clip split at 1000ms splits pan_keyframes and preserves reverb/echo/pitch on both halves
    let (split_tl, right_id) = app
        .split_timeline_clip(&project_id, "a_ambient", "voice_1", 1_000, None, "gui")
        .expect("split clip");
    let left_dsp = split_tl.clip_audio_dsp("voice_1");
    let right_dsp = split_tl.clip_audio_dsp(&right_id);
    assert_eq!(left_dsp.reverb, expected_dsp.reverb);
    assert_eq!(right_dsp.reverb, expected_dsp.reverb);
    assert_eq!(left_dsp.echo, expected_dsp.echo);
    assert_eq!(right_dsp.echo, expected_dsp.echo);
    assert_eq!(left_dsp.pitch_semitones, -3.5);
    assert_eq!(right_dsp.pitch_semitones, -3.5);
    assert_eq!(left_dsp.pan_keyframes.len(), 2);
    assert_eq!(left_dsp.pan_keyframes[0].offset_ms, 0);
    assert_eq!(left_dsp.pan_keyframes[1].offset_ms, 1_000);
    assert_eq!(right_dsp.pan_keyframes.len(), 2);
    assert_eq!(right_dsp.pan_keyframes[0].offset_ms, 0);
    assert_eq!(right_dsp.pan_keyframes[1].offset_ms, 1_000);

    // 4. Undo split -> undo set_clip_audio_dsp -> redo restores expected_dsp
    app.undo(&project_id, "gui").expect("undo split");
    app.undo(&project_id, "gui").expect("undo set dsp");
    assert!(app
        .get_timeline(&project_id)
        .expect("tl")
        .clip_audio_dsp("voice_1")
        .is_default());
    app.redo(&project_id, "gui").expect("redo set dsp");
    assert_eq!(
        app.get_timeline(&project_id)
            .expect("tl")
            .clip_audio_dsp("voice_1"),
        expected_dsp
    );
}
